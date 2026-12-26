import { web } from '@e2e-dev/web';
import { codex } from '@e2e-dev/acp';
import type { E2EConfig } from 'e2e';

const desktop = process.env.ACTDSH_READY_URL;
const explore = process.env.npm_lifecycle_event === 'explore';
const script = process.env.npm_lifecycle_event;
const suite = script === 'upgrade' || script === 'released' ? script : desktop ? 'desktop' : 'panel';

export default {
  tests: 'tests/' + suite + '.e2e.ts',
  workers: 1,
  output: '.e2e/' + suite,
  retries: 0,
  timeout: explore ? 300000 : 90000,
  actionTimeout: 45000,
  targets: [{
    name: suite,
    engine: web({ locale: 'en-US' }),
    app: desktop ? { url: new URL(desktop).origin } : {
      url: 'http://127.0.0.1:0/actdsh/',
      command: {
        executable: 'node',
        args: ['../panel/node_modules/vite/bin/vite.js', 'preview', '../panel', '--host', '127.0.0.1', '--port', '{port}', '--strictPort'],
      },
    },
  }],
  ...(explore ? { agents: { default: { executor: codex({ env: { OPENAI_API_KEY: '', CODEX_API_KEY: '' } }) } } } : {}),
} satisfies E2EConfig;
