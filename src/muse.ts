// MuseService v1.0.0 — one shared Muse Code client + session for the whole extension.
// Uses the OFFICIAL @muse-code/sdk. It spawns `muse serve` (the Muse Session
// Protocol host) and talks to it over stdio. There is no public Muse REST API
// and no API key in this code — auth is the `muse` CLI sign-in you already did
// in a terminal (`muse` on first run, or `muse login`).
//
// v0.2.0 fix for "not connected" on Windows:
//   The SDK's host discovery only looks for `muse.exe` on PATH, and its
//   spawn uses Node's child_process.spawn() with NO shell. On Windows the
//   Muse Code installer puts `muse.cmd` at
//   %LOCALAPPDATA%\Programs\muse\muse.cmd, which is often NOT on PATH in
//   VS Code, and a .cmd file cannot be spawned without a shell at all.
//   So v0.1.0 failed silently with MuseHostDiscoveryError / ENOENT and the
//   sidebar just looked "not connected", with no status and no reason.
//   This version:
//     - searches PATH + the known install folders for muse.exe first,
//       then muse.cmd, and reports exactly which path it tried;
//     - spawns a .cmd/.bat through cmd.exe (via the SDK's spawnFn);
//     - captures the host's stderr so a sign-in / auth failure is shown,
//       instead of a blank "not connected";
//     - tears the client down on failure so Reconnect actually retries;
//     - exposes getStatus()/getDiagnostics() so the sidebar and the
//       "Muse: Diagnose Connection" command can show the real cause.
import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ApprovalHandler, MuseClient, Session } from '@muse-code/sdk';

// NOTE: the SDK is ESM-only, while a VS Code extension loads as CommonJS.
// So it is loaded lazily with a dynamic import() instead of a static import
// — that works on every VS Code version, no bundler needed.
async function loadSdk(): Promise<typeof import('@muse-code/sdk')> {
  return await import('@muse-code/sdk');
}

type ApprovalRequest = Parameters<ApprovalHandler>[0];

let client: MuseClient | undefined;
let session: Session | undefined;
let sessionRoot: string | undefined;

export type MuseStatus = 'unknown' | 'connecting' | 'connected' | 'failed';
let status: MuseStatus = 'unknown';
let lastError = '';
let lastMuseBin = '';
let lastResolvedVia = '';
let lastStderr: string[] = [];

export function getStatus(): MuseStatus { return status; }
export function getLastError(): string { return lastError; }
export function getLastMuseBin(): string { return lastMuseBin; }

export function getDiagnostics(): string {
  const lines = [
    `Status: ${status}`,
    `Muse binary tried: ${lastMuseBin || '(none yet)'}`,
    `Found via: ${lastResolvedVia || '(not resolved yet)'}`,
    `Workspace: ${workspaceRoot() ?? '(no folder open)'}`,
    `VS Code: ${vscode.version} on ${process.platform}`,
  ];
  if (lastError) { lines.push(`Last error: ${lastError}`); }
  if (lastStderr.length) { lines.push(`Host stderr (last ${lastStderr.length} lines):`, ...lastStderr.slice(-10)); }
  return lines.join('\n');
}

function cfg() {
  return vscode.workspace.getConfiguration('muse');
}

function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function configuredMuseBin(): string | undefined {
  // Only honour an EXPLICIT user setting, not the default 'muse'.
  const inspected = cfg().inspect<string>('museBin');
  const explicit = inspected?.workspaceValue ?? inspected?.globalValue ?? inspected?.workspaceFolderValue;
  if (explicit && explicit.trim() && explicit.trim() !== 'muse') { return explicit.trim(); }
  return undefined;
}

function isCmdFile(p: string): boolean {
  const lower = p.toLowerCase();
  return lower.endsWith('.cmd') || lower.endsWith('.bat');
}

function fileExists(p: string): boolean {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** Run `where muse.exe` / `where muse.cmd` on Windows, `which` elsewhere. */
function searchPath(name: string): string | undefined {
  try {
    const cmd = process.platform === 'win32' ? `where ${name}` : `which ${name}`;
    const out = cp.execSync(cmd, { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/)[0]?.trim();
    if (out && fileExists(out)) { return out; }
  } catch { /* not on PATH */ }
  return undefined;
}

export interface ResolvedMuseBin {
  bin: string;
  via: string;
  needsShell: boolean;
}

/**
 * Find the real Muse binary. Order matters on Windows:
 *   1. explicit muse.museBin setting
 *   2. muse.exe on PATH (what the SDK itself looks for)
 *   3. muse.cmd on PATH
 *   4. %LOCALAPPDATA%\Programs\muse\muse.exe, then muse.cmd
 *   5. %ProgramFiles%\muse\muse.exe, then muse.cmd
 * Throws a plain-English error naming every place checked.
 */
export async function resolveMuseBin(): Promise<ResolvedMuseBin> {
  const explicit = configuredMuseBin();
  if (explicit) {
    if (fileExists(explicit) || !explicit.includes(path.sep)) {
      return { bin: explicit, via: 'muse.museBin setting', needsShell: isCmdFile(explicit) };
    }
    throw new Error(
      `Muse binary not found at the path in your setting muse.museBin: ${explicit}\n` +
      `Fix it in Settings, or clear the setting and let Muse search for it.`
    );
  }

  const checked: string[] = [];
  if (process.platform === 'win32') {
    const exeOnPath = searchPath('muse.exe');
    if (exeOnPath) { return { bin: exeOnPath, via: 'muse.exe on PATH', needsShell: false }; }
    checked.push('muse.exe on PATH');
    const cmdOnPath = searchPath('muse.cmd');
    if (cmdOnPath) { return { bin: cmdOnPath, via: 'muse.cmd on PATH', needsShell: true }; }
    checked.push('muse.cmd on PATH');

    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const known = [
      path.join(localAppData, 'Programs', 'muse', 'muse.exe'),
      path.join(localAppData, 'Programs', 'muse', 'muse.cmd'),
      path.join(programFiles, 'muse', 'muse.exe'),
      path.join(programFiles, 'muse', 'muse.cmd'),
      path.join(os.homedir(), '.local', 'bin', 'muse.exe'),
    ];
    for (const candidate of known) {
      checked.push(candidate);
      if (fileExists(candidate)) {
        return { bin: candidate, via: `install folder (${candidate})`, needsShell: isCmdFile(candidate) };
      }
    }
  } else {
    const found = searchPath('muse');
    if (found) { return { bin: found, via: 'muse on PATH', needsShell: false }; }
    checked.push('muse on PATH');
  }

  throw new Error(
    `Muse Code is not installed or not on PATH.\n` +
    `Checked: ${checked.join(', ')}.\n` +
    `Install it first: in PowerShell run  irm https://dev.meta.ai/install.ps1 | iex  ` +
    `then run  muse  once and sign in in your browser, then run Muse: Reconnect.`
  );
}

/** `muse --version`, with a shell on Windows so a .cmd binary works. */
export async function checkMuseCli(): Promise<{ bin: string; via: string; version: string }> {
  const resolved = await resolveMuseBin();
  lastMuseBin = resolved.bin;
  lastResolvedVia = resolved.via;
  const version = await new Promise<string>((resolveVersion, rejectVersion) => {
    cp.execFile(resolved.bin, ['--version'], { shell: resolved.needsShell ? true : undefined, windowsHide: true }, (err, stdout) => {
      if (err) {
        rejectVersion(new Error(
          `Found Muse at ${resolved.bin} but 'muse --version' failed: ${err.message}\n` +
          `Try running  muse --version  yourself in PowerShell. If it asks you to sign in, run  muse  and sign in, then Reconnect.`
        ));
      } else {
        resolveVersion(stdout.trim());
      }
    });
  });
  return { bin: resolved.bin, via: resolved.via, version };
}

/**
 * spawnFn for a .cmd/.bat host: Node's spawn() cannot run a .cmd directly,
 * so go through cmd.exe. Plain .exe / POSIX binaries use the SDK's default.
 * Signature matches the SDK's: spawnFn(bin, args, options).
 */
function cmdShellSpawnFn(
  bin: string,
  args: readonly string[],
  options: Parameters<typeof cp.spawn>[2]
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any {
  // cmd /d /c "<bin>" serve  — /d skips AutoRun, /c runs then exits.
  // The quoted binary is one argument to cmd; serve is passed through.
  return cp.spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', `"${bin}"`, ...args], options as cp.SpawnOptions);
}

/** Pick the "approve once" choice, or undefined if the host didn't offer one. */
function approveOnce(request: ApprovalRequest) {
  return request.availableChoices.find(
    (c) => (c.decision as string) === 'approve' && c.scope === 'once'
  ) ?? request.availableChoices.find((c) => (c.decision as string) === 'approve');
}

/** Pick the "reject / deny" choice, or undefined if the host didn't offer one. */
function deny(request: ApprovalRequest) {
  return request.availableChoices.find(
    (c) => (c.decision as string) === 'reject' || (c.decision as string) === 'deny'
  ) ?? request.availableChoices[request.availableChoices.length - 1];
}

async function decideApproval(
  request: ApprovalRequest
): Promise<{ choiceId: string }> {
  const meta = request as unknown as { toolName?: string; kind?: string };
  const tool = `${meta.toolName ?? ''} ${meta.kind ?? ''}`.toLowerCase();
  const isReadOnly = /read|glob|grep|search|list|view|stat/.test(tool);

  // Read-only tools: auto-approve if the user enabled it (default on).
  // Everything that writes files or runs shell commands ALWAYS asks.
  if (isReadOnly && cfg().get<boolean>('autoApproveReads', true)) {
    const ok = approveOnce(request);
    if (ok) { return { choiceId: ok.choiceId }; }
  }

  const label = meta.toolName ?? meta.kind ?? 'a tool';
  const answer = await vscode.window.showWarningMessage(
    `Muse wants to use ${label}. Allow it once?`,
    { modal: true, detail: request.rawArgs ? request.rawArgs.slice(0, 500) : undefined },
    'Allow once',
    'Deny'
  );
  const picked = answer === 'Allow once' ? approveOnce(request) : deny(request);
  if (!picked) { throw new Error('No approval choice offered by Muse host'); }
  return { choiceId: picked.choiceId };
}

async function closeClient(): Promise<void> {
  session = undefined;
  sessionRoot = undefined;
  if (client) {
    const c = client;
    client = undefined;
    try { await c.close(); } catch { /* already dead */ }
  }
}

export async function ensureSession(): Promise<Session> {
  const root = workspaceRoot();
  if (!root) {
    throw new Error('Open a project folder first (for Gita: File > Open Folder > D:\\gita).');
  }
  if (session && sessionRoot === root && status === 'connected') { return session; }

  status = 'connecting';
  lastError = '';
  lastStderr = [];
  try {
    // Prove the CLI works BEFORE spawning the session host, so a missing
    // binary / unsigned-in CLI gives a clear message instead of a hang.
    const cli = await checkMuseCli();

    if (!client) {
      const sdk = await loadSdk();
      const spawnOptions: Parameters<typeof import('@muse-code/sdk').MuseClient.spawn>[0] = {
        museBin: cli.bin,
        args: ['serve'],
        clientInfo: { name: 'muse_vscode', version: '1.0.0' },
        signal: AbortSignal.timeout(30000),
        onStderr: (chunk: string) => {
          lastStderr.push(chunk.trim());
          if (lastStderr.length > 50) { lastStderr.shift(); }
        },
        // SDK's spawnFn is called as spawnFn(museBin, args, options).
        // Only set it for a .cmd host; a plain .exe uses the SDK default.
        ...(isCmdFile(cli.bin) ? { spawnFn: cmdShellSpawnFn as never } : {}),
      };
      client = await sdk.MuseClient.spawn(spawnOptions);
    }
    session = await client.startSession({ workspaceRoot: root });
    sessionRoot = root;
    session.onApproval((request) => decideApproval(request));
    session.onApprovalError((failure) => {
      vscode.window.showWarningMessage(`Muse approval failed: ${failure.kind}`);
    });
    status = 'connected';
    return session;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // A not-signed-in host usually dies during the handshake with an auth
    // message on stderr — surface that, it is the actual fix.
    const stderrHint = lastStderr.length ? `\nHost said: ${lastStderr.slice(-3).join(' | ')}` : '';
    const authHint = /auth|sign|login|unauthor|token|session|expired/i.test(msg + stderrHint)
      ? `\nThis looks like a sign-in problem, not a missing install. Run  muse  in a terminal, sign in in your browser, then run Muse: Reconnect.`
      : '';
    lastError = `${msg}${stderrHint}${authHint}`;
    status = 'failed';
    // Never keep a half-dead client: the next Reconnect must start clean.
    await closeClient();
    status = 'failed';
    throw new Error(lastError);
  }
}

export async function askMuse(prompt: string): Promise<string> {
  const s = await ensureSession();
  const result = await s.run(prompt);
  return result.finalText ?? '(Muse finished with no text reply.)';
}

export async function newSession(): Promise<void> {
  await closeClient();
  await ensureSession();
}

export async function reconnect(): Promise<Session> {
  await closeClient();
  status = 'unknown';
  return ensureSession();
}

export async function dispose(): Promise<void> {
  await closeClient();
  status = 'unknown';
}
