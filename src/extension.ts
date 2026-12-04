import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { askMuse, checkMuseCli, dispose, ensureSession, getDiagnostics, getLastError, getStatus, newSession, reconnect } from './muse';

// v0.2.0: a real connection status, so "not connected" is never silent.
// The status bar shows Connected / Connecting / Not connected, and
// "Muse: Diagnose Connection" writes the exact cause to the Muse output
// channel instead of leaving the user guessing.
let statusBar: vscode.StatusBarItem | undefined;
let output: vscode.OutputChannel | undefined;

function setStatus(text: string, tooltip: string, command?: string) {
  if (!statusBar) { return; }
  statusBar.text = text;
  statusBar.tooltip = tooltip;
  if (command) { statusBar.command = command; }
  statusBar.show();
}

function refreshStatusBar() {
  const s = getStatus();
  if (s === 'connected') { setStatus('$(sparkle) Muse: Connected', 'Muse is connected. Click to diagnose.', 'muse.diagnose'); }
  else if (s === 'connecting') { setStatus('$(sync~spin) Muse: Connecting…', 'Muse is connecting…', 'muse.diagnose'); }
  else if (s === 'failed') { setStatus('$(warning) Muse: Not connected', `Muse is not connected: ${getLastError().split('\n')[0] || 'unknown error'}. Click to diagnose and fix.`, 'muse.diagnose'); }
  else { setStatus('$(circle-outline) Muse: Not connected', 'Muse has not connected yet. Click to check and connect.', 'muse.checkSetup'); }
}

function log(line: string) {
  output?.appendLine(line);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function showError(e: unknown) {
  const msg = e instanceof Error ? e.message : String(e);
  vscode.window.showErrorMessage(`Muse: ${msg}`);
}

async function withProgress<T>(title: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: false },
      async () => fn()
    );
  } catch (e) {
    showError(e);
    return undefined;
  }
}

/** Run `muse --version` via the fixed resolver (muse.exe, muse.cmd, install folders). */
async function checkMuseInstalled(): Promise<string> {
  const cli = await checkMuseCli();
  return `${cli.version} (${cli.bin})`;
}

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'vendor', '.vscode', 'dist', 'build',
  'storage/framework/cache', 'storage/framework/sessions', 'storage/logs',
]);
// Never bundle secrets or uploads: .env holds APP_KEY / DB credentials,
// and storage/app holds uploads. muse-bundle.md is the bundle's own output.
const SKIP_FILES = new Set(['.env', 'muse-bundle.md']);
function isSecretOrUpload(rel: string, name: string): boolean {
  if (SKIP_FILES.has(name) || name.startsWith('.env.')) { return true; }
  if (name.startsWith('.')) { return true; } // dotfiles: .env, .htaccess, etc.
  const p = rel.replace(/\\/g, '/');
  return p.startsWith('storage/app/') || p.startsWith('storage/framework/');
}
const SKIP_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.pdf', '.zip', '.exe', '.dll', '.so', '.lock']);
const MAX_FILE_BYTES = 100 * 1024;

async function collectFiles(dir: string, out: string[], relBase: string): Promise<void> {
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) { continue; }
    const full = path.join(dir, entry.name);
    const rel = path.relative(relBase, full).replace(/\\/g, '/');
    if (entry.isDirectory()) { await collectFiles(full, out, relBase); }
    else if (entry.isFile() && !isSecretOrUpload(rel, entry.name) && !SKIP_EXTS.has(path.extname(entry.name).toLowerCase())) {
      try {
        const stat = await fs.promises.stat(full);
        if (stat.size <= MAX_FILE_BYTES) { out.push(rel); }
      } catch { /* skip unreadable files */ }
    }
  }
}

async function bundleProject(): Promise<string> {
  const root = workspaceRoot();
  if (!root) { throw new Error('Open a project folder first.'); }
  const files: string[] = [];
  await collectFiles(root, files, root);
  const parts: string[] = [`# Project bundle: ${path.basename(root)}`, ``];
  for (const rel of files.slice(0, 300)) {
    const content = await fs.promises.readFile(path.join(root, rel), 'utf8').catch(() => null);
    if (content === null) { continue; }
    parts.push(`--- ${rel} ---\n\`\`\`\n${content}\n\`\`\`\n`);
  }
  return parts.join('\n');
}

function wrapForMuse(file: string, lang: string, code: string): string {
  return `File: ${file}\nLanguage: ${lang}\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\nPlease explain / fix / improve the code above.`;
}

// ---------------------------------------------------------------------------
// Chat webview (sidebar)
// ---------------------------------------------------------------------------

let chatPanel: vscode.WebviewView | undefined;

function chatHtml(webview: vscode.Webview): string {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body{font-family:var(--vscode-font-family);color:var(--vscode-editor-foreground);padding:10px;margin:0}
#log{white-space:pre-wrap;font-size:13px;line-height:1.5}
.msg{margin:0 0 12px;padding:8px 10px;border-radius:8px;background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border)}
.msg.user{background:var(--vscode-input-background)}
#row{display:flex;gap:6px;position:sticky;bottom:0;background:var(--vscode-sideBar-background);padding-top:8px}
#q{flex:1;padding:8px;border:1px solid var(--vscode-input-border);background:var(--vscode-input-background);color:var(--vscode-input-foreground);border-radius:6px}
button{padding:8px 12px;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:0;border-radius:6px;cursor:pointer}
</style></head><body>
<div id="status" class="msg">Status: not connected yet — press Reconnect below, or ask something and I will connect.</div>
<div id="log"><div class="msg">Hi, I'm Muse. Ask me about your open project — I can read and edit its files (I'll ask before writing anything).</div></div>
<div id="row"><input id="q" placeholder="Ask Muse…" /><button id="send">Send</button><button id="reconnect" title="Disconnect and connect again">Reconnect</button></div>
<script>
const vscode = acquireVsCodeApi();
const log = document.getElementById('log');
const q = document.getElementById('q');
const statusEl = document.getElementById('status');
function add(text, cls){ const d=document.createElement('div'); d.className='msg '+cls; d.textContent=text; log.appendChild(d); log.scrollTop=log.scrollHeight; }
function send(){ const v=q.value.trim(); if(!v) return; q.value=''; add(v,'user'); add('Thinking…',''); statusEl.textContent='Status: connecting…'; vscode.postMessage({type:'ask', text:v}); }
document.getElementById('send').addEventListener('click', send);
document.getElementById('reconnect').addEventListener('click', ()=>{ statusEl.textContent='Status: reconnecting…'; vscode.postMessage({type:'reconnect'}); });
q.addEventListener('keydown', e=>{ if(e.key==='Enter') send(); });
window.addEventListener('message', e=>{ const m=e.data; if(m.type==='answer'){ const els=log.querySelectorAll('.msg'); els[els.length-1].textContent=m.text; statusEl.textContent='Status: connected'; } if(m.type==='error'){ const els=log.querySelectorAll('.msg'); els[els.length-1].textContent='Error: '+m.text+' — press Reconnect, or run Muse: Diagnose Connection (Ctrl+Shift+P) for the exact cause.'; statusEl.textContent='Status: NOT connected — '+m.text.split('\\n')[0]; } if(m.type==='status'){ statusEl.textContent='Status: '+m.text; } });
</script></body></html>`;
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

export function activate(context: vscode.ExtensionContext) {
  output = vscode.window.createOutputChannel('Muse');
  context.subscriptions.push(output);
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(statusBar);
  refreshStatusBar();

  const viewProvider: vscode.WebviewViewProvider = {
    resolveWebviewView(view) {
      chatPanel = view;
      view.webview.options = { enableScripts: true };
      view.webview.html = chatHtml(view.webview);
      view.webview.onDidReceiveMessage(async (msg) => {
        if (msg?.type === 'reconnect') {
          try {
            refreshStatusBar();
            await reconnect();
            refreshStatusBar();
            view.webview.postMessage({ type: 'status', text: 'connected — ask away.' });
          } catch (e) {
            refreshStatusBar();
            view.webview.postMessage({ type: 'error', text: e instanceof Error ? e.message : String(e) });
          }
          return;
        }
        if (msg?.type !== 'ask') { return; }
        try {
          refreshStatusBar();
          const answer = await askMuse(String(msg.text));
          refreshStatusBar();
          view.webview.postMessage({ type: 'answer', text: answer });
        } catch (e) {
          refreshStatusBar();
          view.webview.postMessage({ type: 'error', text: e instanceof Error ? e.message : String(e) });
        }
      });
    },
  };
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('muse.chat', viewProvider));

  // Diagnose: the exact fix for "not connected". Writes the full report
  // to the Muse output channel and shows the one-line cause.
  context.subscriptions.push(vscode.commands.registerCommand('muse.diagnose', async () => {
    output?.show(true);
    log('--- Muse Diagnose Connection ---');
    log(getDiagnostics());
    try {
      const cli = await checkMuseCli();
      log(`CLI check: OK — ${cli.version} via ${cli.via}`);
      log('CLI is fine. Now testing a real session (muse serve handshake)…');
      await ensureSession();
      refreshStatusBar();
      log('Session check: OK — connected.');
      vscode.window.showInformationMessage('Muse: Connected. The full report is in Output > Muse.');
    } catch (e) {
      refreshStatusBar();
      const msg = e instanceof Error ? e.message : String(e);
      log(`FAILED: ${msg}`);
      log('--- end of report ---');
      const choice = await vscode.window.showErrorMessage(
        `Muse is not connected: ${msg.split('\n')[0]}`,
        'Show full report', 'Sign in (run muse)', 'Reconnect'
      );
      if (choice === 'Show full report') { output?.show(true); }
      else if (choice === 'Sign in (run muse)') { await vscode.commands.executeCommand('muse.signIn'); }
      else if (choice === 'Reconnect') { await vscode.commands.executeCommand('muse.reconnect'); }
    }
  }));

  context.subscriptions.push(vscode.commands.registerCommand('muse.reconnect', async () => {
    try {
      refreshStatusBar();
      await reconnect();
      refreshStatusBar();
      vscode.window.showInformationMessage('Muse: Connected.');
    } catch (e) {
      refreshStatusBar();
      showError(e);
    }
  }));

  // Background check on startup: never blocks VS Code, just sets the
  // status bar so "not connected" is visible immediately, with a reason.
  void checkMuseInstalled()
    .then((v) => { log(`Muse CLI found on startup: ${v}`); refreshStatusBar(); })
    .catch((e: unknown) => {
      log(`Muse CLI check on startup failed: ${e instanceof Error ? e.message : String(e)}`);
      refreshStatusBar();
    });

  context.subscriptions.push(vscode.commands.registerCommand('muse.openChat', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.muse');
  }));

  context.subscriptions.push(vscode.commands.registerCommand('muse.askSelection', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) {
      vscode.window.showInformationMessage('Select some code first, then run Muse: Ask About Selection.');
      return;
    }
    const file = vscode.workspace.asRelativePath(editor.document.uri);
    const code = editor.document.getText(editor.selection);
    const prompt = wrapForMuse(file, editor.document.languageId, code);
    const answer = await withProgress('Muse is thinking…', () => askMuse(prompt));
    if (answer) {
      const doc = await vscode.workspace.openTextDocument({ content: answer, language: 'markdown' });
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
    }
  }));

  context.subscriptions.push(vscode.commands.registerCommand('muse.askFile', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) { vscode.window.showInformationMessage('Open a file first.'); return; }
    const file = vscode.workspace.asRelativePath(editor.document.uri);
    const answer = await withProgress('Muse is reading the file…', () =>
      askMuse(wrapForMuse(file, editor.document.languageId, editor.document.getText())));
    if (answer) {
      const doc = await vscode.workspace.openTextDocument({ content: answer, language: 'markdown' });
      await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
    }
  }));

  // Fallback for the personal Muse chat (muse.ai) — no API, so copy/paste.
  // These three commands work even before Muse Code is installed.
  context.subscriptions.push(vscode.commands.registerCommand('muse.copySelection', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) { return; }
    const text = wrapForMuse(
      vscode.workspace.asRelativePath(editor.document.uri),
      editor.document.languageId,
      editor.document.getText(editor.selection)
    );
    await vscode.env.clipboard.writeText(text);
    vscode.window.showInformationMessage('Copied for Muse — paste it into your Muse chat.');
  }));

  context.subscriptions.push(vscode.commands.registerCommand('muse.bundleProject', async () => {
    const bundle = await withProgress('Bundling project for Muse…', () => bundleProject());
    if (!bundle) { return; }
    const root = workspaceRoot()!;
    const outPath = path.join(root, 'muse-bundle.md');
    await fs.promises.writeFile(outPath, bundle, 'utf8');
    await vscode.env.clipboard.writeText(bundle);
    vscode.window.showInformationMessage(`Bundled ${bundle.length.toLocaleString()} chars — saved to muse-bundle.md and copied. Paste it into Muse.`);
  }));

  // v0.3.0: Start the bridge INSIDE VS Code, so the Muse in your
  // browser can read/write the project open here. It runs the bundled
  // muse-bridge.py (Python stdlib only) in a terminal, on 127.0.0.1:8899.
  // Copy the token it prints, start the tunnel (Connect-Muse.bat does
  // both), and send the tunnel link + token to Muse in the browser.
  context.subscriptions.push(vscode.commands.registerCommand('muse.startBridge', async () => {
    const root = workspaceRoot();
    if (!root) { vscode.window.showInformationMessage('Open a project folder first.'); return; }
    const bridge = path.join(context.extensionPath, 'muse-bridge.py');
    if (!fs.existsSync(bridge)) { vscode.window.showErrorMessage('Muse: muse-bridge.py is missing from the extension. Reinstall the .vsix.'); return; }
    const terminal = vscode.window.createTerminal({ name: 'Muse Bridge', cwd: root });
    terminal.show();
    terminal.sendText(`python "${bridge}" --root "${root}" --port 8899`);
    vscode.window.showInformationMessage('Muse Bridge started in the terminal — copy the TOKEN it prints, then start the tunnel (Connect-Muse.bat) and send the tunnel link + token to Muse in your browser.');
  }));

  context.subscriptions.push(vscode.commands.registerCommand('muse.openTerminal', async () => {
    const root = workspaceRoot();
    const terminal = vscode.window.createTerminal({ name: 'Muse Code', cwd: root });
    terminal.show();
    terminal.sendText('muse');
  }));

  context.subscriptions.push(vscode.commands.registerCommand('muse.checkSetup', async () => {
    try {
      const version = await checkMuseInstalled();
      const root = workspaceRoot() ?? '(no folder open)';
      log(`Check Setup: CLI OK — ${version}, project: ${root}`);
      await ensureSession();
      refreshStatusBar();
      vscode.window.showInformationMessage(`Muse Code ready and connected: ${version} — project: ${root}`);
    } catch (e) {
      refreshStatusBar();
      const msg = e instanceof Error ? e.message : String(e);
      log(`Check Setup failed: ${msg}`);
      if (/not installed|not on PATH|not found/i.test(msg)) {
        const install = await vscode.window.showErrorMessage(
          'Muse Code is not installed. Install it with Meta’s official installer?',
          'Install Muse Code', 'Diagnose', 'Cancel'
        );
        if (install === 'Install Muse Code') {
          const terminal = vscode.window.createTerminal({ name: 'Install Muse Code' });
          terminal.show();
          // Official Windows installer from Meta. macOS/Linux: curl -fsSL https://dev.meta.ai/install.sh | bash
          terminal.sendText('irm https://dev.meta.ai/install.ps1 | iex');
        } else if (install === 'Diagnose') {
          await vscode.commands.executeCommand('muse.diagnose');
        }
      } else {
        const choice = await vscode.window.showErrorMessage(`Muse: ${msg.split('\n')[0]}`, 'Diagnose', 'Sign in (run muse)', 'Cancel');
        if (choice === 'Diagnose') { await vscode.commands.executeCommand('muse.diagnose'); }
        else if (choice === 'Sign in (run muse)') { await vscode.commands.executeCommand('muse.signIn'); }
      }
    }
  }));

  context.subscriptions.push(vscode.commands.registerCommand('muse.signIn', async () => {
    const terminal = vscode.window.createTerminal({ name: 'Muse Sign In', cwd: workspaceRoot() });
    terminal.show();
    terminal.sendText('muse');
    vscode.window.showInformationMessage('Sign in in the terminal when Muse asks — it opens your browser.');
  }));

  context.subscriptions.push(vscode.commands.registerCommand('muse.newSession', async () => {
    await withProgress('Starting a new Muse session…', () => newSession());
    refreshStatusBar();
    vscode.window.showInformationMessage('New Muse session started.');
  }));

  context.subscriptions.push({ dispose: () => { void dispose(); } });
}

export function deactivate() {
  return dispose();
}
