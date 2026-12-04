// Diagnose the Muse connection — run this in PowerShell, no VS Code needed.
//   node scripts/diagnose-muse.mjs
//   node scripts/diagnose-muse.mjs --root D:\gita
// It prints exactly which step fails, instead of a silent "not connected":
//   1. finds muse.exe / muse.cmd (PATH + %LOCALAPPDATA%\Programs\muse)
//   2. runs `muse --version`
//   3. spawns `muse serve` via the official @muse-code/sdk and starts a session
// Exit code 0 = connected, 1 = not connected (reason printed above).
import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MuseClient } from '@muse-code/sdk';

const args = process.argv.slice(2);
const rootFlag = args.indexOf('--root');
const workspaceRoot = rootFlag >= 0 ? args[rootFlag + 1] : process.cwd();
const isWin = process.platform === 'win32';

function log(step, msg) { console.log(`[${step}] ${msg}`); }
function fail(msg) { console.error(`\n[FAIL] ${msg}`); process.exit(1); }

// --- 1. find the binary (same order as the extension v0.2.0) ---------------
import { execSync } from 'node:child_process';
function where(name) {
  try {
    const out = execSync(isWin ? `where ${name}` : `which ${name}`, { encoding: 'utf8' }).trim().split(/\r?\n/)[0]?.trim();
    return out && existsSync(out) ? out : undefined;
  } catch { return undefined; }
}

let bin, via;
if (isWin) {
  bin = where('muse.exe'); via = bin ? 'muse.exe on PATH' : undefined;
  if (!bin) { bin = where('muse.cmd'); via = bin ? 'muse.cmd on PATH' : undefined; }
  if (!bin) {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    for (const c of [
      join(localAppData, 'Programs', 'muse', 'muse.exe'),
      join(localAppData, 'Programs', 'muse', 'muse.cmd'),
      join(process.env.ProgramFiles || 'C:\\Program Files', 'muse', 'muse.exe'),
    ]) { if (existsSync(c)) { bin = c; via = `install folder (${c})`; break; } }
  }
} else {
  bin = where('muse'); via = bin ? 'muse on PATH' : undefined;
}
if (!bin) {
  log('1/3 find muse', 'NOT FOUND');
  fail(
    'Muse Code is not installed or not on PATH.\n' +
    'Checked: muse.exe / muse.cmd on PATH, %LOCALAPPDATA%\\Programs\\muse\\muse.exe and muse.cmd.\n' +
    'Fix: in PowerShell run  irm https://dev.meta.ai/install.ps1 | iex\n' +
    'Then run  muse  once and sign in in your browser, then run this script again.'
  );
}
log('1/3 find muse', `OK — ${bin} (${via})`);
const needsShell = bin.toLowerCase().endsWith('.cmd') || bin.toLowerCase().endsWith('.bat');

// --- 2. muse --version -------------------------------------------------------
const version = await new Promise((resolve, reject) => {
  execFile(bin, ['--version'], { shell: needsShell ? true : undefined, windowsHide: true }, (err, stdout) => {
    err ? reject(err) : resolve(stdout.trim());
  });
}).catch((e) => fail(`Found Muse at ${bin} but 'muse --version' failed: ${e.message}\nFix: run  muse --version  yourself in PowerShell. If it asks you to sign in, run  muse  and sign in, then try again.`));
log('2/3 muse --version', `OK — ${version}`);

// --- 3. spawn muse serve + start a session ----------------------------------
log('3/3 muse serve', 'starting session (this is the step VS Code does)…');
const spawnFn = needsShell
  ? (b, a, opts) => spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', `"${b}"`, ...a], opts)
  : undefined;
const client = await MuseClient.spawn({
  museBin: bin,
  args: ['serve'],
  clientInfo: { name: 'muse_diagnose', version: '1.0.0' },
  signal: AbortSignal.timeout(30000),
  ...(spawnFn ? { spawnFn } : {}),
  onStderr: (chunk) => process.stderr.write(`[muse stderr] ${chunk}`),
}).catch((e) => fail(`'muse serve' failed to start: ${e.message}\nFix: this is usually a sign-in problem. Run  muse  in a terminal, sign in in your browser, then run this script again.`));

try {
  const session = await client.startSession({ workspaceRoot });
  log('3/3 muse serve', `OK — session started in ${workspaceRoot}`);
  console.log('\n[PASS] Connected. VS Code should now connect too — run Muse: Reconnect in VS Code.');
} catch (e) {
  fail(`Session start failed: ${e.message}\nFix: run  muse  in a terminal and sign in, then run this script again.`);
} finally {
  await client.close();
}
