'use strict';
// Fast directory enumeration for the custom picker.
// Plain readdir + stat only — NO shell thumbnail generation, so it stays instant
// even in a folder full of 40+ GB recordings.
const fs = require('fs');
const path = require('path');

async function listVideos(dir, extSet) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (e) {
    return { dir, error: e.message, files: [] };
  }
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!extSet.has(ext)) continue;
    const full = path.join(dir, ent.name);
    let st;
    try { st = await fs.promises.stat(full); } catch (_) { continue; }
    files.push({
      name: ent.name,
      path: full,
      size: st.size,
      mtimeMs: st.mtimeMs,
    });
  }
  // Newest first by default.
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return { dir, error: null, files };
}

module.exports = { listVideos };
