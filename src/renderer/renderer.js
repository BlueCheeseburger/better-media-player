'use strict';
const { ipcRenderer } = require('electron');
const path = require('path');
const { PlayerEngine } = require('./player');

GlassFX.init();

// Optional file logging for headless diagnosis (QTP_DEBUG=1).
const DBG = !!process.env.QTP_DEBUG;
let dbgLog = () => {};
if (DBG) {
  const fs = require('fs');
  const os = require('os');
  const logPath = require('path').join(process.cwd(), 'renderer-debug.log');
  dbgLog = (...a) => { try { fs.appendFileSync(logPath, `[${Date.now()}] ${a.join(' ')}\n`); } catch (_) {} };
  try { fs.writeFileSync(logPath, ''); } catch (_) {}
  window.onerror = (m, s, l, c, err) => dbgLog('ERROR', m, `${s}:${l}`, err && err.stack);
  window.addEventListener('unhandledrejection', (e) => dbgLog('REJECT', e.reason && (e.reason.stack || e.reason)));
  dbgLog('renderer boot');
}

// ---------------- Icons ----------------
const ICONS = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
  rewind: '<svg viewBox="0 0 24 24"><path d="M11 6L4 12l7 6V6zm9 0l-7 6 7 6V6z"/></svg>',
  ff: '<svg viewBox="0 0 24 24"><path d="M13 6l7 6-7 6V6zM4 6l7 6-7 6V6z"/></svg>',
  vol: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 5V4L8 9H4zm12 3a4 4 0 00-2-3.5v7A4 4 0 0016 12zm-2-7.5v2.1a6 6 0 010 10.8v2.1a8 8 0 000-15z"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 5V4L8 9H4zm15.5 3l2.3-2.3-1.4-1.4L18 10.6 15.7 8.3l-1.4 1.4L16.6 12l-2.3 2.3 1.4 1.4L18 13.4l2.3 2.3 1.4-1.4L19.5 12z"/></svg>',
  trim: '<svg viewBox="0 0 24 24"><path d="M9.6 7.4a3 3 0 10-1.4 1.4L11 11.6l-2.8 2.8a3 3 0 101.4 1.4L20 6H17l-4.6 4.6zM6 8a1 1 0 110-2 1 1 0 010 2zm0 10a1 1 0 110-2 1 1 0 010 2z"/><path d="M14 13l6 5h-3l-4.5-3.8z"/></svg>',
  overflow: '<svg viewBox="0 0 24 24"><path d="M6 10a2 2 0 100 4 2 2 0 000-4zm6 0a2 2 0 100 4 2 2 0 000-4zm6 0a2 2 0 100 4 2 2 0 000-4z"/></svg>',
};

// ---------------- DOM ----------------
const $ = (id) => document.getElementById(id);
const stage = $('stage');
const canvas = $('video');
const tbTitle = $('tb-title');
const btnPlay = $('btn-play');
const btnMute = $('btn-mute');
const btnRewind = $('btn-rewind');
const btnFF = $('btn-ff');
const btnTrim = $('btn-trim');
const btnOverflow = $('btn-overflow');
const volume = $('volume');
const timeCur = $('time-cur');
const timeDur = $('time-dur');
const track = $('track');
const trackPlayed = $('track-played');
const trackKnob = $('track-knob');
const overflowMenu = $('overflow-menu');
const ctxmenu = $('ctxmenu');
const speedList = $('speed-list');

btnPlay.innerHTML = ICONS.play;
btnRewind.innerHTML = ICONS.rewind;
btnFF.innerHTML = ICONS.ff;
btnMute.innerHTML = ICONS.vol;
btnTrim.innerHTML = ICONS.trim;
btnOverflow.innerHTML = ICONS.overflow;

const SPEEDS = [0.5, 1.0, 1.25, 1.5, 2.0];

// ---------------- User paths ----------------
// Derived from the home directory so nothing machine-specific is baked into
// the source. Override with QTP_OBS_DIR / QTP_VIDEOS_DIR.
function firstExisting(paths) {
  const fs = require('fs');
  for (const p of paths) { try { if (fs.existsSync(p)) return p; } catch (_) {} }
  return paths[paths.length - 1];
}
const HOME = require('os').homedir();
const DEFAULT_OBS_DIR = process.env.QTP_OBS_DIR || path.join(HOME, 'Downloads', 'OBS Recordings');
const DEFAULT_VIDEOS_DIR = process.env.QTP_VIDEOS_DIR || firstExisting([
  path.join(HOME, 'OneDrive', 'Videos'),
  path.join(HOME, 'Videos'),
]);
const CLIPS_DIR = path.join(DEFAULT_VIDEOS_DIR, 'ARB Clips');
$('folder-videos').dataset.folder = DEFAULT_VIDEOS_DIR;
$('folder-videos').title = DEFAULT_VIDEOS_DIR;
$('folder-clips').dataset.folder = CLIPS_DIR;
$('folder-clips').title = CLIPS_DIR;

// ---------------- State ----------------
let engine = null;
let meta = null;
let trimMode = false;
let trimIn = 0, trimOut = 0;
let exportModeCopy = true; // Lossless vs Frame-exact
let seeking = false;

// ---------------- Window controls ----------------
$('tb-min').onclick = () => ipcRenderer.invoke('window-control', 'minimize');
$('tb-max').onclick = () => ipcRenderer.invoke('window-control', 'maximize');
$('tb-close').onclick = () => ipcRenderer.invoke('window-control', 'close');

// ---------------- IPC from main ----------------
ipcRenderer.on('open-file', (_e, file) => { dbgLog('ipc open-file', file); openFile(file); });
ipcRenderer.on('show-picker', () => { dbgLog('ipc show-picker'); showPicker(DEFAULT_OBS_DIR); });
ipcRenderer.send('renderer-ready');

// ---------------- Open / load ----------------
async function openFile(file) {
  const pickerWasOpen = !picker.hidden;
  hidePicker();
  try {
    meta = await ipcRenderer.invoke('probe', file);
  } catch (e) {
    alert('Could not read this file:\n' + path.basename(file) + '\n\n' + e.message);
    // Don't strand the user on a blank window -- put the picker back.
    if (pickerWasOpen || !meta) showPicker(DEFAULT_OBS_DIR);
    return;
  }
  dbgLog('probed', JSON.stringify(meta));
  tbTitle.textContent = path.basename(file);
  document.title = path.basename(file);
  if (engine) engine.destroy();
  engine = new PlayerEngine(canvas);
  engine.onTime = onTime;
  engine.onEnded = () => setPlayIcon(false);
  engine.onPlayStateChange = setPlayIcon;
  trimIn = 0;
  await engine.load(meta);
  trimOut = meta.durationSec;
  timeDur.textContent = fmt(meta.durationSec);
  buildSpeedMenu();
  onTime(0);
  dbgLog('loaded; decode', engine.decodeW + 'x' + engine.decodeH, 'outFps', engine.outFps, 'hasAudio', meta.hasAudio);
  if (DBG) window.__engine = engine;
}

function setPlayIcon(playing) {
  btnPlay.innerHTML = playing ? ICONS.pause : ICONS.play;
  btnPlay.title = playing ? 'Pause' : 'Play';
}

function onTime(t) {
  if (!meta) return;
  timeCur.textContent = fmt(t);
  if (!seeking) {
    const frac = meta.durationSec ? t / meta.durationSec : 0;
    trackPlayed.style.width = (frac * 100) + '%';
    trackKnob.style.left = (frac * 100) + '%';
  }
}

// ---------------- Transport ----------------
function togglePlay() {
  if (!engine) return;
  if (engine.playing) engine.pause();
  else engine.play();
}
btnPlay.onclick = togglePlay;
btnRewind.onclick = () => engine && engine.seek(engine.currentTime() - 10);
btnFF.onclick = () => engine && engine.seek(engine.currentTime() + 10);

btnMute.onclick = () => {
  if (!engine) return;
  engine.setMuted(!engine.muted);
  btnMute.innerHTML = engine.muted ? ICONS.mute : ICONS.vol;
};
volume.oninput = () => {
  if (!engine) return;
  engine.setVolume(parseFloat(volume.value));
  if (engine.muted && parseFloat(volume.value) > 0) { engine.setMuted(false); btnMute.innerHTML = ICONS.vol; }
};

// ---------------- Scrubber ----------------
function trackFraction(clientX) {
  const r = track.getBoundingClientRect();
  return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
}
track.addEventListener('mousedown', (e) => {
  // Trim handles stop propagation, so the track still seeks in trim mode.
  if (!meta || !meta.durationSec) return;
  seeking = true;
  const move = (ev) => {
    const f = trackFraction(ev.clientX);
    trackPlayed.style.width = (f * 100) + '%';
    trackKnob.style.left = (f * 100) + '%';
    timeCur.textContent = fmt(f * meta.durationSec);
  };
  const up = (ev) => {
    seeking = false;
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', up);
    engine.seek(trackFraction(ev.clientX) * meta.durationSec);
  };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', up);
  move(e);
});

// ---------------- Overflow + speed menu ----------------
function buildSpeedMenu() {
  const cur = engine ? engine.speed : 1;
  speedList.innerHTML = '';
  SPEEDS.forEach((s) => {
    const el = document.createElement('div');
    el.className = 'menu-item' + (s === cur ? ' checked' : '');
    el.textContent = s === 1 ? '1.0×' : (s + '×');
    el.onclick = (e) => { e.stopPropagation(); setSpeed(s); closeMenus(); };
    speedList.appendChild(el);
  });
}
function setSpeed(s) {
  if (!engine) return;
  engine.setSpeed(s);
  buildSpeedMenu();
}
btnOverflow.onclick = (e) => {
  e.stopPropagation();
  const showing = !overflowMenu.hidden;
  closeMenus();
  if (showing) return;
  buildSpeedMenu();
  const r = btnOverflow.getBoundingClientRect();
  overflowMenu.hidden = false;
  overflowMenu.style.left = Math.min(r.left, window.innerWidth - 210) + 'px';
  overflowMenu.style.top = (r.top - overflowMenu.offsetHeight - 8) + 'px';
  // Overflow menu sits near the right edge; open its submenu leftward.
  overflowMenu.classList.add('sub-left');
  $('mi-speed').classList.remove('open');
};
// Clicking "Playback Speed" pins its submenu open too.
$('mi-speed').onclick = (e) => {
  e.stopPropagation();
  $('mi-speed').classList.toggle('open');
};
function closeMenus() { overflowMenu.hidden = true; ctxmenu.hidden = true; }
document.addEventListener('click', closeMenus);

// ---------------- Context menu ----------------
stage.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!meta) return;
  closeMenus();
  const items = [];
  items.push({ label: engine.playing ? 'Pause' : 'Play', fn: togglePlay });
  items.push({ sep: true });
  items.push({ label: 'Speed', sub: SPEEDS.map((s) => ({
    label: (s === 1 ? '1.0×' : s + '×') + (engine.speed === s ? '  ✓' : ''),
    fn: () => setSpeed(s),
  })) });
  items.push({ label: 'Re-encode as', sub: [
    { label: 'MP4 (H.264)', fn: () => startReencode('mp4', 'h264') },
    { label: 'MKV (HEVC)', fn: () => startReencode('mkv', 'hevc') },
    { label: 'MOV (H.264)', fn: () => startReencode('mov', 'h264') },
    { label: 'WEBM (AV1)', fn: () => startReencode('webm', 'av1') },
  ] });
  items.push({ sep: true });
  items.push({ label: 'Trim…', fn: () => setTrimMode(true) });
  items.push({ label: 'Open…', fn: () => showPicker(DEFAULT_OBS_DIR) });
  renderCtxMenu(items, e.clientX, e.clientY);
});

function renderCtxMenu(items, x, y) {
  const content = $('ctx-content');
  content.innerHTML = '';
  items.forEach((it) => {
    if (it.sep) { const s = document.createElement('div'); s.className = 'menu-sep'; content.appendChild(s); return; }
    const el = document.createElement('div');
    el.className = 'menu-item' + (it.sub ? ' has-sub' : '');
    el.innerHTML = `<span>${it.label}</span>` + (it.sub ? '<span class="chev">›</span>' : '');
    if (it.sub) {
      const sub = document.createElement('div');
      sub.className = 'glass submenu';
      sub.innerHTML = '<span class="glass-warp"></span>';
      const mc = document.createElement('div'); mc.className = 'menu-content';
      it.sub.forEach((s) => {
        const se = document.createElement('div'); se.className = 'menu-item'; se.textContent = s.label;
        se.onclick = (ev) => { ev.stopPropagation(); s.fn(); closeMenus(); };
        mc.appendChild(se);
      });
      sub.appendChild(mc); el.appendChild(sub);
      // Clicking the parent pins the submenu open (hover also reveals it).
      el.onclick = (ev) => {
        ev.stopPropagation();
        const wasOpen = el.classList.contains('open');
        content.querySelectorAll('.menu-item.open').forEach((n) => n.classList.remove('open'));
        el.classList.toggle('open', !wasOpen);
      };
    } else {
      el.onclick = (ev) => { ev.stopPropagation(); it.fn(); closeMenus(); };
    }
    content.appendChild(el);
  });
  ctxmenu.hidden = false;
  ctxmenu.style.left = Math.min(x, window.innerWidth - 230) + 'px';
  ctxmenu.style.top = Math.min(y, window.innerHeight - ctxmenu.offsetHeight - 10) + 'px';
  // Open submenus leftward if the menu is in the right half of the window.
  ctxmenu.classList.toggle('sub-left', x > window.innerWidth * 0.5);
}

// ---------------- Trim ----------------
const trimbar = $('trimbar');
const trimRegion = $('trim-region');
const trimInHandle = $('trim-in');
const trimOutHandle = $('trim-out');
const trimInTime = $('trim-in-time');
const trimOutTime = $('trim-out-time');

btnTrim.onclick = () => setTrimMode(!trimMode);

function setTrimMode(on) {
  trimMode = on;
  trimbar.hidden = !on;
  trimRegion.hidden = !on;
  trimInHandle.hidden = !on;
  trimOutHandle.hidden = !on;
  track.classList.toggle('trimming', on);
  if (on) {
    trimIn = 0;
    trimOut = meta.durationSec;
    updateTrimUI();
  }
}

function updateTrimUI() {
  if (!meta || !meta.durationSec) return;
  const a = trimIn / meta.durationSec, b = trimOut / meta.durationSec;
  trimRegion.style.left = (a * 100) + '%';
  trimRegion.style.width = ((b - a) * 100) + '%';
  trimInHandle.style.left = (a * 100) + '%';
  trimOutHandle.style.left = (b * 100) + '%';
  trimInTime.value = fmtMs(trimIn);
  trimOutTime.value = fmtMs(trimOut);
}

function dragHandle(handle, isIn) {
  handle.addEventListener('pointerdown', (e) => {
    if (!meta || !meta.durationSec) return;
    e.preventDefault();
    e.stopPropagation();
    handle.setPointerCapture(e.pointerId);
    // Minimum clip length so the two handles can never cross or collapse.
    const minLen = Math.min(0.05, meta.durationSec / 100);
    const move = (ev) => {
      const t = trackFraction(ev.clientX) * meta.durationSec;
      if (isIn) trimIn = Math.max(0, Math.min(t, trimOut - minLen));
      else trimOut = Math.min(meta.durationSec, Math.max(t, trimIn + minLen));
      updateTrimUI();
      dbgLog('trim drag', isIn ? 'in' : 'out', trimIn.toFixed(3), trimOut.toFixed(3));
    };
    const up = (ev) => {
      handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
    move(e);
  });
}
dragHandle(trimInHandle, true);
dragHandle(trimOutHandle, false);

trimInTime.onchange = () => { trimIn = clampT(parseTs(trimInTime.value)); if (trimIn >= trimOut) trimIn = trimOut - 0.05; updateTrimUI(); };
trimOutTime.onchange = () => { trimOut = clampT(parseTs(trimOutTime.value)); if (trimOut <= trimIn) trimOut = trimIn + 0.05; updateTrimUI(); };
function clampT(t) { return Math.max(0, Math.min(meta.durationSec, t)); }

$('mode-copy').onclick = () => { exportModeCopy = true; $('mode-copy').classList.add('active'); $('mode-encode').classList.remove('active'); };
$('mode-encode').onclick = () => { exportModeCopy = false; $('mode-encode').classList.add('active'); $('mode-copy').classList.remove('active'); };
$('trim-cancel').onclick = () => setTrimMode(false);
$('trim-apply').onclick = () => openSaveModal('trim');

// ---------------- Save modal + export ----------------
const saveModal = $('save-modal');
const saveName = $('save-name');
let saveFolder = '';
let saveContext = null; // { kind:'trim'|'reencode', container, videoCodec }

function openSaveModal(kind, opts = {}) {
  closeMenus();
  const base = path.basename(meta.path, path.extname(meta.path));
  let ext, suffix;
  if (kind === 'trim') {
    ext = path.extname(meta.path);
    suffix = '_trim';
    saveContext = { kind, container: ext.slice(1).toLowerCase() };
    $('save-title').textContent = 'Save trimmed clip';
    $('save-sub').textContent = exportModeCopy
      ? 'Lossless — start snaps to the nearest keyframe (instant).'
      : 'Frame-exact — re-encodes with NVENC (slower).';
  } else {
    ext = '.' + opts.container;
    suffix = '_reenc';
    saveContext = { kind, container: opts.container, videoCodec: opts.videoCodec };
    $('save-title').textContent = 'Re-encode as ' + opts.container.toUpperCase();
    $('save-sub').textContent = 'Runs in the background with NVENC when available.';
  }
  saveName.value = base + suffix + ext;
  saveFolder = DEFAULT_VIDEOS_DIR;
  highlightFolder(DEFAULT_VIDEOS_DIR);
  saveModal.hidden = false;
}

function highlightFolder(folder) {
  document.querySelectorAll('.folder-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.folder === folder);
  });
}
document.querySelectorAll('.folder-btn[data-folder]').forEach((b) => {
  b.onclick = () => { saveFolder = b.dataset.folder; highlightFolder(saveFolder); };
});
$('folder-other').onclick = async () => {
  const f = await ipcRenderer.invoke('choose-folder');
  if (f) { saveFolder = f; highlightFolder(''); }
};
$('save-cancel').onclick = () => { saveModal.hidden = true; };
$('save-go').onclick = doExport;

let exporting = false;
async function doExport() {
  if (exporting) return;               // guard against a double-click
  const name = saveName.value.trim();
  if (!name) { alert('Please enter a file name.'); return; }
  if (/[<>:"/\\|?*]/.test(name)) {
    alert('The file name can\'t contain: < > : " / \\ | ? *');
    return;
  }
  const out = path.join(saveFolder, name);
  const exists = await ipcRenderer.invoke('path-exists', out);
  if (exists && !confirm('“' + name + '” already exists.\nOverwrite it?')) return;
  exporting = true;
  saveModal.hidden = true;

  const id = 'job-' + Date.now();
  const job = { id, input: meta.path, output: out, durationSec: meta.durationSec };
  if (saveContext.kind === 'trim') {
    job.startSec = trimIn; job.endSec = trimOut;
    job.mode = exportModeCopy ? 'trim-copy' : 'trim-encode';
    job.videoCodec = codecForContainer(saveContext.container);
    job.container = saveContext.container;
    if (trimMode) setTrimMode(false);
  } else {
    job.mode = 'reencode';
    job.videoCodec = saveContext.videoCodec;
    job.container = saveContext.container;
    if (engine.speed !== 1) job.speed = engine.speed;
  }
  showToast('Exporting ' + path.basename(out) + '…', id);
  try {
    const res = await ipcRenderer.invoke('start-export', job);
    finishToast(res);
  } finally {
    exporting = false;
  }
}

function codecForContainer(c) {
  if (c === 'webm') return 'av1';
  if (c === 'mkv') return 'hevc';
  return 'h264';
}

function startReencode(container, videoCodec) {
  openSaveModal('reencode', { container, videoCodec });
}

// ---------------- Toast ----------------
const toast = $('toast');
let toastJobId = null;
function showToast(label, id) {
  toastJobId = id;
  $('toast-label').textContent = label;
  $('toast-fill').style.width = '0%';
  toast.hidden = false;
}
ipcRenderer.on('export-progress', (_e, p) => {
  if (p.id !== toastJobId) return;
  $('toast-fill').style.width = (p.percent || 0).toFixed(0) + '%';
});
function finishToast(res) {
  if (res && res.ok) {
    $('toast-label').textContent = 'Saved ✓';
    $('toast-fill').style.width = '100%';
    setTimeout(() => { toast.hidden = true; }, 2200);
  } else if (res && res.canceled) {
    toast.hidden = true;
  } else {
    $('toast-label').textContent = 'Export failed';
    console.error(res && res.error);
    setTimeout(() => { toast.hidden = true; }, 4000);
  }
  toastJobId = null;
}
$('toast-cancel').onclick = () => { if (toastJobId) ipcRenderer.invoke('cancel-export', toastJobId); };

// ---------------- Picker ----------------
const picker = $('picker');
let pickerFiles = [];
let pickerSort = { key: 'mtimeMs', dir: -1 };

async function showPicker(dir) {
  picker.hidden = false;
  // Only offer a way out once something is actually loaded, so the app never
  // dead-ends on a black screen at cold start.
  $('picker-close').hidden = !meta;
  $('picker-dir').textContent = dir;
  $('picker-list').innerHTML = '<div class="picker-empty">Loading…</div>';
  const res = await ipcRenderer.invoke('list-obs-folder', dir);
  if (res.error) { $('picker-list').innerHTML = '<div class="picker-empty">' + res.error + '</div>'; return; }
  pickerFiles = res.files;
  renderPicker();
}
function hidePicker() { picker.hidden = true; }

// Escape / backdrop click / ✕ all dismiss the picker (once a video is loaded).
$('picker-close').onclick = () => { if (meta) hidePicker(); };
picker.addEventListener('mousedown', (e) => { if (e.target === picker && meta) hidePicker(); });

function renderPicker() {
  const list = $('picker-list');
  const files = [...pickerFiles].sort((a, b) => {
    const k = pickerSort.key;
    return (a[k] > b[k] ? 1 : a[k] < b[k] ? -1 : 0) * pickerSort.dir;
  });
  if (!files.length) { list.innerHTML = '<div class="picker-empty">No videos in this folder.</div>'; return; }
  list.innerHTML = '';
  files.forEach((f) => {
    const row = document.createElement('div');
    row.className = 'picker-row';
    row.innerHTML =
      `<div class="col-name">${escapeHtml(f.name)}</div>` +
      `<div class="col-date">${fmtDate(f.mtimeMs)}</div>` +
      `<div class="col-size">${fmtSize(f.size)}</div>`;
    row.onclick = () => openFile(f.path);
    list.appendChild(row);
  });
}
document.querySelectorAll('.picker-cols .sortable').forEach((c) => {
  c.onclick = () => {
    const key = c.dataset.sort;
    if (pickerSort.key === key) pickerSort.dir *= -1;
    else pickerSort = { key, dir: key === 'name' ? 1 : -1 };
    renderPicker();
  };
});
$('picker-browse').onclick = openDialog;
async function openDialog() {
  const f = await ipcRenderer.invoke('open-file-dialog');
  if (f) openFile(f);
}

// ---------------- Keyboard ----------------
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.code === 'Escape') {
    if (!saveModal.hidden) { saveModal.hidden = true; return; }
    if (!picker.hidden && meta) { hidePicker(); return; }
    if (!overflowMenu.hidden || !ctxmenu.hidden) { closeMenus(); return; }
    if (trimMode) { setTrimMode(false); return; }
    return;
  }
  if (!engine || !picker.hidden) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.code === 'ArrowLeft') engine.seek(engine.currentTime() - 5);
  else if (e.code === 'ArrowRight') engine.seek(engine.currentTime() + 5);
  else if (e.code === 'ArrowUp') { volume.value = Math.min(1, parseFloat(volume.value) + 0.05); volume.oninput(); }
  else if (e.code === 'ArrowDown') { volume.value = Math.max(0, parseFloat(volume.value) - 0.05); volume.oninput(); }
});

// ---------------- Idle-hide controls ----------------
let idleTimer = null;
function poke() {
  stage.classList.remove('idle');
  clearTimeout(idleTimer);
  if (DBG) return;
  idleTimer = setTimeout(() => { if (engine && engine.playing) stage.classList.add('idle'); }, 2600);
}
stage.addEventListener('mousemove', poke);
poke();

// ---------------- Formatting helpers ----------------
function fmt(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
           : `${m}:${String(s).padStart(2, '0')}`;
}
function fmtMs(sec) {
  sec = Math.max(0, sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60), ms = Math.round((sec - Math.floor(sec)) * 1000);
  const base = h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
                 : `${m}:${String(s).padStart(2, '0')}`;
  return `${base}.${String(ms).padStart(3, '0')}`;
}
function parseTs(str) {
  str = (str || '').trim();
  if (!str) return 0;
  const parts = str.split(':').map(parseFloat);
  let s = 0;
  if (parts.length === 3) s = parts[0] * 3600 + parts[1] * 60 + parts[2];
  else if (parts.length === 2) s = parts[0] * 60 + parts[1];
  else s = parts[0];
  return isNaN(s) ? 0 : s;
}
function fmtSize(bytes) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return n.toFixed(n < 10 && i > 0 ? 1 : 0) + ' ' + u[i];
}
function fmtDate(ms) {
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { year: '2-digit', month: 'short', day: 'numeric' }) +
    ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
function escapeHtml(s) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

