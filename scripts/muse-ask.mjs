// Standalone test — same connection as the extension, without VS Code.
// Usage (from the extension folder, after `npm install`):
//   node scripts/muse-ask.mjs "Explain the login flow in this project"
//   node scripts/muse-ask.mjs --root D:\gita "Where is the admin login handled?"
// Requires: `muse` CLI installed and signed in (`muse` once in a terminal).
import { MuseClient } from '@muse-code/sdk';

const args = process.argv.slice(2);
const rootFlag = args.indexOf('--root');
const workspaceRoot = rootFlag >= 0 ? args[rootFlag + 1] : process.cwd();
const prompt = args.filter((a, i) => a !== '--root' && i !== rootFlag + 1 && i !== rootFlag).join(' ')
  || 'Summarize this project in 5 bullet points.';

const client = await MuseClient.spawn({
  args: ['serve'],
  clientInfo: { name: 'muse_vscode', version: '1.0.0' },
});
try {
  const session = await client.startSession({ workspaceRoot });
  session.onApproval(() => {
    // Standalone script: deny everything that needs approval, read-only only.
    throw new Error('Approval needed — run this prompt inside VS Code instead, where you can approve it.');
  });
  const result = await session.run(prompt);
  console.log(result.finalText ?? '(no text reply)');
  if (result.usage) { console.error(`\n[tokens: ${JSON.stringify(result.usage)}]`); }
} finally {
  await client.close();
}
