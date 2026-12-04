# Publishing — Marketplace + GitHub

Do these on your own PC. Nothing here needs a token except the Marketplace
publish, and the token is yours — never paste it into a chat.

## A. Push to GitHub

The repo is <https://github.com/shiboshreeroydev/muse-vscode> (create it on
GitHub first if it does not exist yet: github.com → New repository →
name `muse-vscode`, Public, no README — this folder already has one).

From this folder, in PowerShell (Windows) or a terminal (Linux/macOS):

```powershell
git init
git add .
git commit -m "Muse for VS Code v1.0.0"
git branch -M main
git remote add origin https://github.com/shiboshreeroydev/muse-vscode.git
git push -u origin main
```

Or just double-click **`push-to-github.bat`** (Windows) — it runs exactly
those commands. On Linux/macOS: `bash push-to-github.sh`.

GitHub will ask you to sign in the first time. If your Windows Git is signed
in as a different account (this happened before with the `gita` repo — the
credential was `bdblackhathacker`, who had no permission on
`shiboshreeroydev/gita`), sign out of that account first or use a Personal
Access Token for `shiboshreeroydev`.

Tag the release after the push:

```powershell
git tag v1.0.0
git push origin v1.0.0
```

Pushing the tag also triggers the GitHub Action below.

## B. Publish to the VS Code Marketplace

### One-time setup (do once)

1. **Create a publisher** at
   <https://marketplace.visualstudio.com/manage> — sign in with the same
   Microsoft account you use for VS Code, click **Create publisher**, and use
   publisher id **`devil`** (must match `"publisher": "devil"` in
   `package.json`).
2. **Create a Personal Access Token (PAT)** at
   <https://dev.azure.com/> → User settings (top right) → Personal access
   tokens → New Token:
   - Name: `vscode-marketplace`
   - Organization: **All accessible organizations**
   - Scopes: **Marketplace → Manage** (only that one)
   - Copy the token now — Azure shows it only once.
3. **Log in once from your PC:**

   ```powershell
   npx --yes @vscode/vsce login devil
   ```

   Paste the PAT when asked. It is stored locally on your PC only.

### Publish this version

From this folder:

```powershell
npm install
npm run compile
npx --yes @vscode/vsce publish
```

That uploads `muse-vscode-1.0.0.vsix` to the Marketplace under publisher
`devil`. It appears at
<https://marketplace.visualstudio.com/items?itemName=devil.muse-vscode>
(allow a few minutes, then search "Muse" in VS Code Extensions).

### Publish from GitHub Actions (automatic)

1. In the repo: Settings → Secrets and variables → Actions → New repository
   secret. Name: `VSCE_PAT`, value: the PAT from step 2 above.
2. Push a version tag: `git tag v1.0.0 && git push origin v1.0.0`.
3. The workflow in `.github/workflows/publish.yml` runs `npm ci`, `tsc`,
   and `vsce publish` for you. Check Actions for the result.

### Publish a new version later

1. Bump `"version"` in `package.json` (e.g. `1.0.1`) and add a
   `CHANGELOG.md` entry.
2. `npx --yes @vscode/vsce publish` — vsce bumps nothing for you; the
   version in `package.json` is what gets published.
3. `git tag v1.0.1 && git push origin v1.0.1` to publish via Actions too.

## C. Install on your PC (no Marketplace needed)

You don't have to publish to use it:

1. In VS Code: `Ctrl+Shift+P` → **Extensions: Install from VSIX…**
2. Pick `muse-vscode-1.0.0.vsix`.
3. Install Muse Code first if you haven't:
   `irm https://dev.meta.ai/install.ps1 | iex`, then run `muse` once and
   sign in.
