# Better Media Player

A better Windows media player that lets you trim without having to open another
app — styled after Apple's QuickTime Player, with frosted **Liquid Glass**
controls, and built specifically for the very large AV1/MKV OBS recordings that
most players choke on.

It plays 40+ GB, multi-hour AV1 captures smoothly, and adds trimming, speed
control, background re-encoding, and Explorer "Open with" integration.

![Better Media Player](assets/screenshot.png)

---

## Why it exists

Windows video players struggle with OBS's typical output: **AV1 video + AAC audio
in an MKV container**, often tens of gigabytes and many hours long. Media Player
and friends either refuse the codec, stall generating thumbnails, or try to index
the whole file before playing.

This player streams and seeks on demand and never loads a file into memory.

## How it works

The signature Liquid Glass look requires the control bar to **frost over the live
video** behind it. CSS `backdrop-filter` can only sample pixels that exist in the
page compositor — a native video surface would punch a hole straight through the
effect. So:

```
ffmpeg ──raw RGBA frames──▶ <canvas> in the DOM ──▶ glass blurs/refracts it
   └────raw PCM audio─────▶ AudioWorklet ──▶ master A/V clock
```

Consequences of that design, all of them useful here:

- **Any codec/container works** — decoding is ffmpeg's problem, not Chromium's.
  AV1-in-MKV plays with no extensions installed.
- **Audio is the clock.** The worklet reports how many samples it has actually
  played, and video frames are presented against that. Verified in sync to within
  a frame over multi-minute playback.
- **Huge files stay cheap.** Playback decodes only to the current window size
  (capped at 1080p) and re-decodes on resize; exports always use the
  full-resolution source.

## Requirements

- Windows 10/11, Node.js 18+
- ffmpeg + ffprobe. Auto-located from the OBS deps folder, `FFMPEG_DIR`, or `PATH`.
- Optional: an NVIDIA GPU for NVENC-accelerated exports (falls back to
  libx264/libx265/SVT-AV1).

## Install

```bash
git clone https://github.com/BlueCheeseburger/better-media-player.git
cd better-media-player
npm install
npm start
```

If Electron's binary fails to download (common behind a TLS-inspecting
proxy/AV), run:

```bash
powershell -ExecutionPolicy Bypass -File scripts/install-electron.ps1
```

This keeps TLS verification **on** — it exports the Windows root CA store to a
PEM bundle, points Node at it, and repairs the extract if needed.

## Explorer integration

```bash
npm run register     # adds "Better Media Player" to right-click → Open with
npm run unregister   # removes it
```

HKCU-only, so no administrator prompt. Associates `.mp4 .mkv .mov .avi .webm .m4v`.

- **Launched with a file** (double-click / Open with) → plays it immediately.
- **Launched with no file** → opens a fast custom picker on
  `Downloads\OBS Recordings`: plain directory enumeration with name / modified /
  size, sortable, **no shell thumbnailing**, so it's instant even with 40 GB files
  in the folder.

## Features

| Area | Details |
|---|---|
| **Transport** | Play/pause, ±10 s skip, drag scrubber, volume + mute, elapsed / duration |
| **Keyboard** | `Space` play/pause · `←/→` ±5 s · `↑/↓` volume · `Esc` close menu / trim / picker |
| **Speed** | 0.5× / 1.0× / 1.25× / 1.5× / 2.0× from the `…` menu or right-click, with pitch-corrected audio |
| **Trim** | Scissors toggles in/out handles on the scrubber — drag them or type exact timestamps |
| **Trim export** | **Lossless** (`-c copy`, instant, start snaps to nearest keyframe) or **Frame-exact** (NVENC re-encode) |
| **Save location** | One-click `OneDrive\Videos` or `OneDrive\Videos\ARB Clips`, or pick any folder. Warns before overwriting |
| **Re-encode as** | MP4 (H.264) · MKV (HEVC) · MOV (H.264) · WEBM (AV1), in the background with a progress toast |

## Project layout

```
src/main/                  Electron main process
  main.js                    window, single-instance, file args, IPC, dialogs
  ffmpeg.js                  binary locator, ffprobe metadata, encoder detection
  exporter.js                trim / re-encode jobs with progress (NVENC-aware)
  picker-data.js             fast directory enumeration (no thumbnails)
src/renderer/
  player.js                  ffmpeg → canvas + Web Audio engine, A/V sync
  pcm-worklet.js             AudioWorklet PCM player / master clock
  renderer.js                UI wiring: controls, trim, menus, picker, export
  glass.js                   Liquid Glass SVG displacement filter
  displacement-maps.js       displacement map data
  index.html / styles.css    chrome + glass material
scripts/
  register.ps1               file-association registration
  install-electron.ps1       TLS-safe Electron binary repair
```

## Known limitations

- Pause, seek, and speed changes respawn ffmpeg from the new keyframe, so there's
  a brief hitch on resume. This is the tradeoff of decoding into the page
  compositor, which is what makes the frost-over-video effect possible.
- No frame-stepping or subtitle rendering yet.

## Credits

Liquid Glass material adapted from
[liquid-glass-react](https://github.com/rdev/liquid-glass-react) — SVG
`feDisplacementMap` edge refraction with chromatic aberration over a blurred,
saturated backdrop.

## License

MIT
