# Changelog

## 1.0.0 — 2026-12-05

First public release, ready for the VS Code Marketplace and GitHub.

- Sidebar Muse chat (webview) + status bar with real connection state
  (Connected / Connecting / Not connected, with the reason).
- All 12 commands: Open Chat, Start Bridge, Ask About Selection, Ask About
  File, Open Muse Code in Terminal, Check Setup, Sign In, New Session,
  Diagnose Connection, Reconnect, Copy Selection, Bundle Project.
- Windows `muse.exe` / `muse.cmd` resolver fix: searches PATH, then
  `%LOCALAPPDATA%\Programs\muse\` and `%ProgramFiles%\muse\`, and spawns
  `.cmd` through `cmd.exe` — the root cause of the old silent
  "not connected".
- `Muse: Diagnose Connection` — full report (binary tried, CLI version,
  session handshake, host stderr) in Output > Muse.
- `Muse: Start Bridge for Browser Muse` — bundled `muse-bridge.py` (Python
  stdlib only) on `127.0.0.1:8899` with a one-time token, so the Muse in your
  browser can read/write the project open in VS Code. Never serves `.env`,
  `.git`, `vendor`, `node_modules` or `storage/app`.
- Bundle Project: max 300 files / 100 KB each, skips secrets and uploads.
- 128×128 marketplace icon, MIT license, publish workflow
  (`.github/workflows/publish.yml`).

### Earlier history (pre-1.0.0)

- **0.3.0** — Bridge command added; bridge search hardened (skips build /
  public / storage / vendor, 300-file / 50-hit caps, BrokenPipe-safe).
- **0.2.0** — Connection status bar, Diagnose command, Windows
  muse.exe/muse.cmd resolver, stderr capture, clean reconnect.
- **0.1.0** — First build: SDK chat, Ask Selection/File, copy/bundle
  fallbacks. Failed silently on Windows when only `muse.cmd` existed.
