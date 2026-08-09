# Claude Code Instructions — Better Media Player

## Repository
- GitHub: https://github.com/BlueCheeseburger/better-media-player
- **You must push to the GitHub repo whenever a major feature is shipped.**
  A "major feature" means anything user-visible: a new capability, a fixed bug
  the user reported, a UI change, or a dependency upgrade. Commit with a clear
  message and push to `master` in the same turn the work is finished — do not
  leave shipped work uncommitted.
- Push directly to `master`. Do not create branches.

## Building / running
- Electron app. `npm install`, then `npm start`.
- This machine inspects TLS, which breaks Electron's binary download. If the
  electron binary is missing, run `scripts\install-electron.ps1` — it trusts the
  Windows root CA store (keeping TLS verification ON) and repairs the install.
  Do not disable certificate verification.

## Media engine
- ffmpeg/ffprobe are shelled out to. `src/main/ffmpeg.js` resolves them from
  `FFMPEG_DIR`, then OBS's bundled deps under `%USERPROFILE%\obs-studio\.deps\`,
  then common install locations, then PATH.
- Test against real OBS recordings in `%USERPROFILE%\Downloads\OBS Recordings`
  (AV1/MKV, some 40+ GB). That folder rotates — always enumerate it for a current
  file rather than hardcoding a filename.

## Privacy
- **Never hardcode absolute user paths.** Derive from `os.homedir()` /
  `%USERPROFILE%` and allow env-var overrides. The GitHub repo is public and must
  not leak the user's real name via file paths, in source, docs, or screenshots.
- Check screenshots before committing: no window titles, paths, or third-party
  usernames/chat.
- NVENC (`h264_nvenc` / `hevc_nvenc` / `av1_nvenc`) is available on this GPU.

## Testing UI changes
Set `QTP_DEBUG=1` to write `renderer-debug.log` / `main-debug.log` and capture
`shot.png` after `QTP_SHOT_MS` ms. With `QTP_TEST=1` the app also executes
`test-script.js` in the renderer before the screenshot and writes
`test-result.json` — use this to verify interactions (drags, menus) headlessly.
Delete these scratch files before committing.
