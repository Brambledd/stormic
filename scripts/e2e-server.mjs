import { CustomCliAdapter } from '../src/adapters/custom-cli.ts';
import { startWebServer } from '../src/web/server.ts';
import { loadConfig } from '../src/core/config.ts';
import { readdir } from 'node:fs/promises';

if (!process.send) throw new Error('Run pnpm test:e2e or pnpm web:e2e');
const cwd = process.cwd();
const { config, sourcePath } = loadConfig(cwd);
if (!sourcePath) throw new Error('Missing isolated E2E config');

// Restrict the test adapter to the two fixed stdin-only fixture programs.
const commands = new Map(config.agents.map(a => [a.id, JSON.stringify([a.command, a.extraArgs])]));
class FixtureAdapter extends CustomCliAdapter {
  capabilities = { ...new CustomCliAdapter().capabilities, supportsReadOnly: true };
  invoke(req) {
    if (commands.get(req.agent.id) !== JSON.stringify([req.agent.command, req.agent.extraArgs])) throw new Error('Unknown E2E program');
    return super.invoke(req);
  }
}
const adapters = new Map([['custom-cli', new FixtureAdapter()]]);
if (config.agents.some(a => a.adapter === 'openai-api')) {
  adapters.set('openai-api', {
    kind: 'openai-api', checkAvailable: async () => ({ ok: true }),
    async *invoke(req) {
      if (req.permissionMode !== 'read-only' || req.allowEdit || req.sessionId || req.inbox ||
          req.cwd === cwd || (await readdir(req.cwd)).length || !req.prompt.includes('portableUsage.snapshot()')) {
        throw Error('Expected a clean read-only plugin request');
      }
      const change = req.prompt.includes('改成 50');
      if (change && !req.prompt.includes('"name":"demo-counter"')) throw Error('No parent definition');
      const definition = { version: 1, name: change ? 'demo-edited' : 'demo-counter', cards: [{
        key: 'cost', source: req.prompt.includes('非法') ? 'shell.exec' : 'usage.totalTokens',
        threshold: change ? 50 : 10000, above: '提醒',
      }] };
      yield { type: 'done', finalText: '合成回复\n<stormic-plugin-draft>' + JSON.stringify(definition) + '</stormic-plugin-draft>' };
    },
  });
}
const handle = await startWebServer({
  adapters, cwd, config, configPath: sourcePath, host: '127.0.0.1', port: 0,
  pickFolder: async () => (process.env.STORMIC_E2E_FOLDER ?? process.env.BRAINSTORMIC_E2E_FOLDER) || null,
});
process.once('disconnect', async () => {
  const closing = handle.close();
  handle.server.closeAllConnections();
  await closing;
});
if (process.connected) process.send({ url: handle.url });
else await handle.close();
