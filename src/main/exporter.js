'use strict';
// Runs ffmpeg export jobs (trim / re-encode / speed) in the background,
// streaming progress back to the renderer. Never blocks the UI thread.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { FFMPEG, listEncoders } = require('./ffmpeg');

const jobs = new Map(); // id -> child process

// Pick the best available encoder for a requested codec family, NVENC first.
async function pickEncoder(codec) {
  const enc = await listEncoders();
  const table = {
    h264: ['h264_nvenc', 'libx264'],
    hevc: ['hevc_nvenc', 'libx265'],
    av1: ['av1_nvenc', 'libsvtav1', 'libaom-av1'],
  };
  const chain = table[codec] || table.h264;
  for (const name of chain) if (enc.has(name)) return name;
  return chain[chain.length - 1];
}

function audioCodecFor(container) {
  if (container === 'webm') return 'libopus';
  return 'aac';
}

// Build ffmpeg arguments for a job.
async function buildArgs(job) {
  const args = ['-hide_banner', '-y'];
  const speed = job.speed && job.speed !== 1 ? job.speed : null;
  const hasTrim = typeof job.startSec === 'number' && typeof job.endSec === 'number';

  if (job.mode === 'trim-copy') {
    // Fast, lossless. -ss before -i seeks to the nearest keyframe (may shift start).
    if (hasTrim) args.push('-ss', String(job.startSec));
    args.push('-i', job.input);
    if (hasTrim) args.push('-t', String(Math.max(0, job.endSec - job.startSec)));
    args.push('-c', 'copy', '-map', '0', '-avoid_negative_ts', 'make_zero');
    // MP4/MOV need faststart for smooth playback of the result.
    if (/\.(mp4|mov|m4v)$/i.test(job.output)) args.push('-movflags', '+faststart');
    args.push('-progress', 'pipe:1', '-nostats', job.output);
    return args;
  }

  // Encode modes (trim-encode or reencode), optionally with speed change.
  const vEnc = await pickEncoder(job.videoCodec || 'h264');
  if (hasTrim) {
    // Accurate seek: -ss AFTER -i decodes to the exact frame.
    args.push('-i', job.input, '-ss', String(job.startSec), '-to', String(job.endSec));
  } else {
    args.push('-i', job.input);
  }

  const container = job.container || guessContainer(job.output);
  const aEnc = audioCodecFor(container);

  if (speed) {
    args.push('-filter:v', `setpts=${(1 / speed).toFixed(6)}*PTS`);
    args.push('-filter:a', `atempo=${speed.toFixed(6)}`);
  }

  // Video encoder + sensible quality defaults per encoder family.
  args.push('-c:v', vEnc);
  if (vEnc.endsWith('_nvenc')) {
    args.push('-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '0');
  } else if (vEnc === 'libx264' || vEnc === 'libx265') {
    args.push('-preset', 'medium', '-crf', '20');
  } else if (vEnc === 'libsvtav1') {
    args.push('-crf', '30', '-preset', '6');
  }
  args.push('-pix_fmt', 'yuv420p');

  // Audio
  args.push('-c:a', aEnc, '-b:a', '192k');

  args.push('-progress', 'pipe:1', '-nostats', job.output);
  return args;
}

function guessContainer(output) {
  const m = /\.([a-z0-9]+)$/i.exec(output);
  return m ? m[1].toLowerCase() : 'mp4';
}

function run(job, onProgress) {
  return new Promise(async (resolve) => {
    let args;
    try {
      // A quick-pick folder (e.g. "ARB Clips") may not exist yet; creating it
      // here avoids a cryptic ffmpeg "No such file or directory".
      fs.mkdirSync(path.dirname(job.output), { recursive: true });
      args = await buildArgs(job);
    } catch (e) {
      return resolve({ ok: false, error: e.message });
    }

    const totalSec = (typeof job.startSec === 'number' && typeof job.endSec === 'number')
      ? Math.max(0.001, (job.endSec - job.startSec) / (job.speed || 1))
      : (job.durationSec || 0) / (job.speed || 1);

    const child = spawn(FFMPEG, args, { windowsHide: true });
    jobs.set(job.id, child);

    let stderrTail = '';
    child.stdout.on('data', (buf) => {
      const text = buf.toString();
      // -progress emits out_time_us / out_time_ms lines.
      const m = /out_time_us=(\d+)/.exec(text);
      if (m && totalSec > 0) {
        const sec = parseInt(m[1], 10) / 1e6;
        onProgress({ percent: Math.min(99, (sec / totalSec) * 100), sec });
      }
      if (/progress=end/.test(text)) onProgress({ percent: 100, sec: totalSec });
    });
    child.stderr.on('data', (buf) => {
      stderrTail = (stderrTail + buf.toString()).slice(-4000);
    });

    child.on('error', (err) => {
      jobs.delete(job.id);
      resolve({ ok: false, error: err.message });
    });
    child.on('close', (code) => {
      jobs.delete(job.id);
      if (code === 0) resolve({ ok: true, output: job.output });
      else if (child.killed) resolve({ ok: false, canceled: true });
      else resolve({ ok: false, error: `ffmpeg exited ${code}\n${stderrTail}` });
    });
  });
}

function cancel(id) {
  const child = jobs.get(id);
  if (child) {
    child.kill('SIGKILL');
    jobs.delete(id);
    return true;
  }
  return false;
}

module.exports = { run, cancel };
