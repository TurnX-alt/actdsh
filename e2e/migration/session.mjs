import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

const credentials = new WeakMap();

export function beforeLaunch({ stage, state, workspace }) {
  assert.ok(existsSync(workspace), '缺少隔离工作区');
  if (stage !== 'before') return;
  const id = randomUUID();
  state.sessionId = 'session-' + id;
  state.title = 'Release check ' + id.slice(0, 8);
  state.message = 'Retain this message ' + randomUUID();
  state.messageId = randomUUID();
  state.added = { message: 'Created after upgrade ' + randomUUID(), messageId: randomUUID() };
  credentials.set(state, { original: randomUUID(), added: randomUUID() });
}

export async function checkSession({ home, dataDir, workspace, stage, state }) {
  const { nonce } = state.plugin;
  const prefix = join(home, 'session-' + nonce);
  const receipt = prefix + '.receipt';
  const credential = credentials.get(state);
  assert.ok(credential, '缺少原始测试凭据');
  const current = stage === 'upgrade' || stage === 'resume';
  const authenticated = new Set();
  const peer = createServer((req, res) => {
    const name = req.url === '/' + nonce + '/original' ? 'original'
      : current && req.url === '/' + nonce + '/added' ? 'added' : null;
    const valid = name && req.method === 'GET' && req.headers.authorization === 'Bearer ' + credential[name];
    if (valid) authenticated.add(name);
    res.writeHead(valid ? 204 : 401).end();
  });
  try {
    peer.listen(0, '127.0.0.1');
    await once(peer, 'listening', { signal: AbortSignal.timeout(5000) });
    const request = { sessionId: state.sessionId, port: peer.address().port };
    if (stage === 'before') {
      const { title, message, messageId } = state;
      request.seed = { title, message, messageId, credential: credential.original };
    }
    if (stage === 'upgrade') request.added = { ...state.added, credential: credential.added };
    writeFileSync(prefix + '.tmp', JSON.stringify(request), { mode: 0o600, flag: 'wx' });
    renameSync(prefix + '.tmp', prefix + '.request');
    const deadline = Date.now() + 45000;
    while (!existsSync(receipt) && Date.now() < deadline) await wait(200);
    assert.ok(existsSync(receipt), '桌面应用未返回会话与凭据验证结果');
    const data = JSON.parse(readFileSync(receipt, 'utf8'));
    if (data.failure) throw new Error(stage + ' 验证失败 ' + data.failure);
    assert.ok(authenticated.has('original') && authenticated.has('added') === current &&
      existsSync(join(dataDir, '.credentials.yaml')), '保存的测试凭据无法用于本机认证');
    assert.equal(data.id, state.sessionId, '会话标识发生变化');
    assert.equal(data.cwd, workspace, '会话所属工作区发生变化');
    assert.equal(data.title, state.title, '会话标题发生变化');
    const expected = [{ id: state.messageId, text: state.message }];
    if (current) expected.push({ id: state.added.messageId, text: state.added.message });
    assert.ok(isDeepStrictEqual(data.messages, expected), '用户消息丢失、重复或被改写');
    assert.ok(Number.isSafeInteger(data.format), '缺少会话格式版本');
    if (stage === 'before') state.sourceFormat = data.format;
    if (stage === 'upgrade') state.targetFormat = data.format;
    if (stage === 'rollback') assert.equal(data.format, state.sourceFormat, '回滚后会话格式不匹配');
    if (stage === 'resume') assert.equal(data.format, state.targetFormat, '恢复新版后会话格式不匹配');
    console.log(stage, '已验证会话、工作区、消息与文件凭据，格式 v' + data.format, '消息', expected.length, '鉴权', authenticated.size);
  } finally {
    peer.close();
    peer.closeAllConnections();
  }
}
