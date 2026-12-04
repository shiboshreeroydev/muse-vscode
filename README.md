<p align="center">
    <img src="icon.png" width="128" height="128" alt="Muse logo">
</p>

# Muse for VS Code

Chat with **Muse** (Meta Muse Code) inside VS Code — and let the Muse in your
browser read/write the project you have open in VS Code.

It uses the **official `@muse-code/sdk`** over `muse serve`. There is no fake
API and no API key anywhere in this code — auth is the `muse` CLI sign-in you
do once in a terminal, with your own Muse account.

## What it does

- **Muse sidebar chat** — ask Muse about your open project. It can read and
  edit files; it always asks before writing anything or running a command.
- **Ask About Selection / Ask About Active File** — right-click code (or use
  the Command Palette) and get an answer in a side document.
- **Bridge for Browser Muse** — `Muse: Start Bridge for Browser Muse` runs the
  bundled `muse-bridge.py` (Python stdlib only, no install needed) on
  `127.0.0.1:8899`. Copy the one-time token it prints, start a tunnel
  (e.g. Cloudflare Tunnel), and send the tunnel link + token to Muse in your
  browser. Muse in the browser can then read/search/write the project open in
  VS Code. The bridge never serves `.env`, `.git`, `vendor`, `node_modules`
  or `storage/app`.
- **Copy Selection / Bundle Project for Muse** — works even before Muse Code
  is installed: copies code as text you can paste into the Muse chat at
  muse.ai.
- **Real connection status** — the status bar shows `Muse: Connected` /
  `Muse: Connecting…` / `Muse: Not connected` with the exact reason, and
  `Muse: Diagnose Connection` writes the full report to Output > Muse.

## Install

### 1. Install Muse Code first (one time, on your PC)

In PowerShell:

```powershell
irm https://dev.meta.ai/install.ps1 | iex
```

Then sign in once:

```powershell
muse
```

This opens your browser — sign in with your Meta/Muse account.

### 2. Install this extension

**From the `.vsix` file (this release):**

1. In VS Code: `Ctrl+Shift+P` → **Extensions: Install from VSIX…**
2. Pick `muse-vscode-1.0.0.vsix`.
3. Reload VS Code if asked.

**From the Marketplace** (once published): search **"Muse"** in the
Extensions view and click Install.

### 3. Open a project and check

Open a folder (e.g. `D:\gita`), then `Ctrl+Shift+P` → **Muse: Check Setup**.
The status bar should show `Muse: Connected`.

## Commands

| Command | What it does |
|---|---|
| `Muse: Open Chat` | Open the Muse sidebar chat |
| `Muse: Start Bridge for Browser Muse` | Start the local bridge on port 8899 so browser Muse can reach this project |
| `Muse: Ask About Selection` | Ask Muse about the selected code |
| `Muse: Ask About Active File` | Ask Muse about the open file |
| `Muse: Open Muse Code in Terminal` | Open a terminal running `muse` |
| `Muse: Check Setup` | Verify the CLI + a real session, offer to install if missing |
| `Muse: Sign In` | Run `muse` in a terminal so you can sign in |
| `Muse: New Session` | Start a fresh Muse session |
| `Muse: Diagnose Connection` | Full connection report in Output > Muse |
| `Muse: Reconnect` | Disconnect and connect again |
| `Muse: Copy Selection for Muse` | Copy selected code, formatted, for pasting into muse.ai |
| `Muse: Bundle Project for Muse` | Bundle the project (max 300 files, no secrets/uploads) into `muse-bundle.md` + clipboard |

## Settings

- `muse.autoApproveReads` (default `true`) — auto-approve read-only tool
  calls. Writes and shell commands always ask you first.
- `muse.model` (default `muse-spark-1.2`) — model id passed to Muse Code.
- `muse.museBin` (default `muse`) — path to the Muse Code binary. Leave it
  alone: the extension searches PATH, then
  `%LOCALAPPDATA%\Programs\muse\muse.exe` / `muse.cmd`, then
  `%ProgramFiles%\muse\`. Only set this if your `muse` lives somewhere else.

## Bridge use (browser Muse ↔ VS Code project)

1. Open the project folder in VS Code.
2. `Ctrl+Shift+P` → **Muse: Start Bridge for Browser Muse**. A terminal
   opens and prints a one-time token.
3. Start a tunnel for port 8899, e.g. `cloudflared tunnel --url http://127.0.0.1:8899`
   (the `Connect-Muse.bat` from the `muse-vscode-connect` pack does bridge +
   tunnel in one double-click).
4. Send the tunnel link **and the token** to Muse in your browser.
5. Close the bridge terminal when you are done — the token dies with it.

## Troubleshooting — "not connected"

Run **Muse: Diagnose Connection** (`Ctrl+Shift+P`). It prints the exact cause
in Output > Muse. The usual causes, in order:

1. **Muse Code is not installed.** Fix: in PowerShell run
   `irm https://dev.meta.ai/install.ps1 | iex`, then run `muse` once and sign
   in, then `Muse: Reconnect`.
2. **Not signed in.** Fix: run `muse` in a terminal, sign in in your browser,
   then `Muse: Reconnect`.
3. **VS Code can't find `muse.cmd`.** On Windows the installer puts
   `muse.cmd` at `%LOCALAPPDATA%\Programs\muse\muse.cmd`, which is often not
   on PATH in VS Code, and a `.cmd` cannot be spawned without a shell. This
   extension already handles that: it searches the install folders and spawns
   `.cmd` through `cmd.exe`. If Diagnose still says "not found", set
   `muse.museBin` in Settings to the full path of `muse.exe` or `muse.cmd`.
4. **No folder open.** Open a project folder first (for Gita:
   File > Open Folder > `D:\gita`).

No VS Code needed? Run the standalone check from this repo (after
`npm install`):

```powershell
node scripts/diagnose-muse.mjs
node scripts/diagnose-muse.mjs --root D:\gita
```

Exit code 0 = connected, 1 = not connected (reason printed above).

## Build from source

```bash
npm install
npm run compile        # tsc, outputs to out/
npm run package        # vsce package -> muse-vscode-1.0.0.vsix
```

Requires Node 18+.

## Icon

The extension icon is a purple-gradient sparkle icon (three white sparkles on
a purple-to-blue gradient), downloaded from Google image search:

- Image: <https://weloyal.uk/proposal-clone/ai-messaging-icon-ai.png>
- Source page: <https://weloyal.uk/>
- Resized to the Marketplace-required 128×128 PNG with Python PIL.

It is a generic AI-assistant sparkle mark, not Meta's official Muse logo.

## License

MIT — see [LICENSE](LICENSE). Copyright (c) 2026 Shiboshree Roy.

## Links

- Repo: <https://github.com/shiboshreeroydev/muse-vscode>
- Issues: <https://github.com/shiboshreeroydev/muse-vscode/issues>
- Publish guide: [PUBLISH.md](PUBLISH.md)
