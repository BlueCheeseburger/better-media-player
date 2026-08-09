'use strict';
// Locates ffmpeg/ffprobe and exposes probing helpers.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const HOME = os.homedir();

// FFMPEG_DIR wins, then OBS's bundled deps, then common install locations,
// then whatever is on PATH.
function candidateDirs() {
  const dirs = [process.env.FFMPEG_DIR || ''];
  // OBS ships ffmpeg in a dated deps folder; match whichever version is present.
  const depsRoot = path.join(HOME, 'obs-studio', '.deps');
  try {
    for (const entry of fs.readdirSync(depsRoot)) {
      if (/^obs-deps-.*-x64$/.test(entry)) dirs.push(path.join(depsRoot, entry, 'bin'));
    }
  } catch (_) { /* obs-studio not present */ }
  dirs.push(
    path.join(HOME, 'scoop', 'apps', 'ffmpeg', 'current', 'bin'),
    'C:\\Program Files\\ffmpeg\\bin',
    'C:\\ffmpeg\\bin',
  );
  return dirs;
}

function resolveBinary(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  for (const dir of candidateDirs()) {
    if (!dir) continue;
    const p = path.join(dir, exe);
    try {
      if (fs.existsSync(p)) return p;
    } catch (_) { /* ignore */ }
  }
  // Fall back to bare name (resolved via PATH by the OS).
  return exe;
}

const FFMPEG = resolveBinary('ffmpeg');
const FFPROBE = resolveBinary('ffprobe');

function ffprobe(file) {
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      file,
    ];
    execFile(FFPROBE, args, { maxBuffer: 1024 * 1024 * 16 }, (err, stdout) => {
      if (err) return reject(err);
      let json;
      try {
        json = JSON.parse(stdout);
      } catch (e) {
        return reject(e);
      }
      const vStream = (json.streams || []).find((s) => s.codec_type === 'video') || {};
      const aStream = (json.streams || []).find((s) => s.codec_type === 'audio');
      const fmt = json.format || {};
      const fr = parseRational(vStream.avg_frame_rate) || parseRational(vStream.r_frame_rate) || 30;
      resolve({
        path: file,
        durationSec: parseFloat(fmt.duration) || parseFloat(vStream.duration) || 0,
        sizeBytes: parseInt(fmt.size, 10) || 0,
        width: vStream.width || 0,
        height: vStream.height || 0,
        fps: fr,
        videoCodec: vStream.codec_name || 'unknown',
        audioCodec: aStream ? aStream.codec_name : null,
        hasAudio: !!aStream,
        pixFmt: vStream.pix_fmt || '',
        container: (fmt.format_name || '').split(',')[0],
      });
    });
  });
}

function parseRational(str) {
  if (!str || typeof str !== 'string') return null;
  const [n, d] = str.split('/').map(Number);
  if (!d) return n || null;
  if (!n) return null;
  return n / d;
}

// Returns true if a given NVENC encoder is available in this ffmpeg build.
let _encoderCache = null;
function listEncoders() {
  if (_encoderCache) return Promise.resolve(_encoderCache);
  return new Promise((resolve) => {
    execFile(FFMPEG, ['-hide_banner', '-encoders'], { maxBuffer: 1024 * 1024 * 8 }, (err, stdout) => {
      const text = (stdout || '') + '';
      const set = new Set();
      text.split(/\r?\n/).forEach((line) => {
        const m = line.trim().match(/^[A-Z.]{6}\s+(\S+)/);
        if (m) set.add(m[1]);
      });
      _encoderCache = set;
      resolve(set);
    });
  });
}

module.exports = { FFMPEG, FFPROBE, ffprobe, listEncoders };
