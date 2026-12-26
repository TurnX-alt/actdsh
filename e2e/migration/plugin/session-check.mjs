import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

async function authenticate(credentials, request, nonce, name, ref, entry) {
  if (entry) {
    if ((await credentials.describe(ref)).configured) throw new Error('测试凭据已存在');
    await credentials.set(ref, entry.credential);
  }
  const info = await credentials.describe(ref);
  const key = await credentials.resolve(ref);
  if (!info.configured || info.source !== 'file' || key?.source !== 'file') throw new Error('测试凭据未从文件恢复');
  await new Promise((resolve, reject) => {
    get({
      hostname: '127.0.0.1', port: request.port, path: '/' + nonce + '/' + name, agent: false,
      headers: { authorization: 'Bearer ' + key.value }, signal: AbortSignal.timeout(5000),
    }, response => {
      response.resume();
      if (response.statusCode === 204) resolve();
      else reject(new Error('本机认证失败'));
    }).on('error', reject);
  });
}

function recordMessage(session, seed, turn) {
  session.append('turn/start', { turn });
  session.append('step/start', { turn, step: 1 });
  session.append('user/message', {
    id: seed.messageId, role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: seed.message }],
  }, { surfaceOp: 'append' });
  session.append('step/end', { turn, step: 1 });
  session.append('turn/end', { turn, reason: { kind: 'completed' } });
}

export async function verifySession(ctx, { home, workspace, stage, nonce }) {
  const prefix = join(home, 'session-' + nonce);
  let phase = 'request';
  let result;
  try {
    const deadline = Date.now() + 30000;
    while (!existsSync(prefix + '.request') && Date.now() < deadline) await wait(150);
    const request = JSON.parse(readFileSync(prefix + '.request', 'utf8'));
    unlinkSync(prefix + '.request');
    if ((stage === 'before') !== Boolean(request.seed)) throw new Error('阶段与输入不符');
    phase = 'credential';
    const credentials = ctx.get('credentials');
    await authenticate(credentials, request, nonce, 'original', 'ACTDSH_RELEASE_TEST_KEY', request.seed);
    const added = 'ACTDSH_UPGRADED_TEST_KEY';
    if (stage === 'upgrade' || stage === 'resume') {
      await authenticate(credentials, request, nonce, 'added', added, request.added);
    } else if ((await credentials.describe(added)).configured) {
      throw new Error('旧版不能读取新版新建凭据');
    }
    phase = 'agent';
    const agents = ctx.get('agents');
    const titles = ctx.get('sessionTitle');
    const agentOptions = ctx.get('agentDefaultModel').currentSelection();
    const { sessionId, seed } = request;
    phase = seed ? 'create' : 'resume';
    const handle = seed
      ? await agents.create({ sessionId, meta: { cwd: workspace }, agentOptions })
      : await agents.resume({ resumeSessionId: sessionId, agentOptions });
    try {
      phase = 'session';
      await handle.agent.whenIdle();
      const { session } = handle.agent;
      if (seed) {
        phase = 'title';
        titles.rename(session, seed.title);
        phase = 'message';
        recordMessage(session, seed, 1);
      }
      if (stage === 'upgrade') recordMessage(session, request.added, 2);
      phase = 'flush';
      await ctx.get('sessions').flush(session);
      phase = 'workspace';
      const registry = ctx.get('workspaceRegistry');
      if (seed) {
        const project = await registry.create(workspace, 'Release project');
        await project.attachSession(session.id);
      }
      const projects = await registry.list();
      if (!projects.some(project => project.sessionIds.includes(session.id))) throw new Error('会话未关联工作区');
      phase = 'readback';
      const messages = session.deriveMessages().filter(m => m.role === 'user' && m.source?.kind === 'user')
        .map(m => ({ id: m.id, text: m.content.map(block => block.text).join('') }));
      result = {
        id: session.id, cwd: session.header.cwd, format: session.header.version,
        title: titles.get(session)?.title, messages,
      };
      phase = 'dispose';
    } finally {
      await handle.dispose();
    }
  } catch (error) {
    const code = [error?.code, error?.name].find(value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{1,70}$/.test(value)) ?? 'unknown';
    result = { failure: phase + ' ' + code };
  }
  writeFileSync(prefix + '.tmp', JSON.stringify(result), { flag: 'wx' });
  renameSync(prefix + '.tmp', prefix + '.receipt');
}
