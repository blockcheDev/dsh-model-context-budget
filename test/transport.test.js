import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as plugin from '../src/host.js';
// Public route of the maintained package; do not derive the expectation from
// the Host implementation, which would also accept a stale generated endpoint.
const ENDPOINT = 'local-model-context-budget/budget';
const RPC_PATH = `/api/${ENDPOINT}`;

const require = createRequire(import.meta.url);
const anchor = process.env.DSH_INSTALL_DIR ?? process.cwd();
const load = name => import(pathToFileURL(require.resolve(name, { paths: [anchor] })).href);

test('实际安装版 Connection：精确预算路由在真实插件作用域内与 Gateway 共存、认证并撤回', async () => {
  const { Context } = await load('@deepseek-ai/cordis');
  const { ConnectionAuthentication, HostConnectionService } = await load('@deepseek-ai/dsh-client-connection');
  const { BasicCompactionEngine } = await load('@deepseek-ai/dsh-compaction-basic');
  const { evaluatePluginCompatibility, getDshRuntimeVersion } = await load('@deepseek-ai/dsh-app-boot');
  const runtimeVersion = getDshRuntimeVersion();
  assert.equal(evaluatePluginCompatibility(require('../package.json')), undefined, runtimeVersion);
  const ctx = new Context();
  // Same-level providers reproduce Cordis's real dependency boundary. Root
  // provisions and direct apply() would hide dependencies in service code.
  await ctx.plugin(provider => {
    provider.provide('webServer', { protocol: 'http:' });
    new ConnectionAuthentication(provider);
  });
  await ctx.plugin({
    inject: ['connection.authentication'],
    apply(provider) {
      new HostConnectionService(provider, []);
    },
  });
  const connection = ctx.connection;
  // Real browser sign-ins receive their own owner Peer, not browserPeer.
  const owner = connection.createPeer({ principal: { kind: 'owner' } });
  ctx['connection.authentication'].register({
    authenticate: request => new Headers(request.headers).get('cookie') === 'budget-test-owner' ? owner : undefined,
  });
  const unregisterOfficial = connection.rpc.intercept('/api', endpoint => endpoint === 'check',
    async () => ({ ok: true, value: 'official gateway' }));
  const request = (endpoint, payload = {}, cookie = 'budget-test-owner', method = endpoint) => new Request(`http://localhost/api/${endpoint}`, {
    method: 'POST', headers: { 'content-type': 'application/json', host: 'localhost', cookie },
    body: JSON.stringify({ type: 'client-request', rpcId: 'test-transport', method, payload }),
  });
  try {
    assert.throws(() => connection.rpc.intercept('/api', () => false, async () => ({})), /already has an interceptor/);
    const agent = { ctx: {}, model: { current: () => ({ provider: 'gateway', model: 'sol' }) } };
    ctx.provide('agents', { get: id => id === 'test-session' ? agent : undefined });
    ctx.provide('llm', {
      listProviders: () => [{ id: 'gateway', name: 'Gateway' }],
      listModels: async () => [{ id: 'sol' }],
      resolveModelInfo: async () => ({ context: { contextWindow: 1_000_000 }, defaultMaxTokens: 128_000 }),
    });
    ctx.provide('tokenMeter', {});
    ctx.provide('sessions', {});
    ctx.provide('sessionProjections', { register: async () => ({}) });
    await ctx.plugin(BasicCompactionEngine, { auto: false });
    ctx.provide('agentPresets', {
      serviceFor: () => ctx.compaction,
      inspectCompositions: () => [{ modules: [{ moduleName: '@deepseek-ai/dsh-compaction-basic' }] }],
      composedPreset: () => 'test',
    });
    ctx.provide('tools', { register() { return () => {}; } });
    const fiber = await ctx.plugin(plugin);
    const shared = connection.createSharedFetchHandler('/api');
    const official = await shared.fetch(request('check'), owner);
    assert.equal((await official.json()).result.value, 'official gateway');
    assert.equal(shared.requestBodyMode({ method: 'POST', url: new URL(`http://localhost${RPC_PATH}`) }), 'buffered');
    const read = await shared.fetch(request(ENDPOINT, { sessionId: 'test-session', action: 'read' }), owner);
    const { result } = await read.json();
    assert.equal(result.ok, true);
    assert.equal(result.value.sessionId, 'test-session');
    assert.equal(result.value.policyError, null);
    const [model] = result.value.providers[0].models;
    assert.equal(model.budget.thresholdTokens, 800_000);
    assert.equal(model.policy.auto, false);
    if (runtimeVersion.startsWith('0.3.')) {
      assert.equal(model.policy.retainTail, true);
      assert.equal(model.budget.retainTokens, 139_520);
    } else {
      assert.equal(model.policy.retainTail, false);
      assert.equal(model.budget.quoteTokens, 32_768);
    }
    const response = await shared.fetch(request(ENDPOINT, { sessionId: 'test-session', action: 'save' }), owner);
    assert.equal(response.status, 200);
    const envelope = await response.json();
    assert.equal(envelope.type, 'server-response');
    assert.equal(envelope.rpcId, 'test-transport');
    assert.equal(envelope.result.error.code, 'budget/request');
    const mismatch = await shared.fetch(request(ENDPOINT, {}, 'budget-test-owner', 'wrong-method'), owner);
    assert.equal((await mismatch.json()).result.error.code, 'budget/request');
    const unauthenticated = await shared.fetch(request(ENDPOINT, {}, ''), owner);
    assert.equal(unauthenticated.status, 401);
    const untrusted = new Request(request(ENDPOINT), { headers: { 'content-type': 'application/json', host: 'untrusted.example', cookie: 'budget-test-owner' } });
    assert.equal((await shared.fetch(untrusted, owner)).status, 403);
    await fiber.dispose();
    assert.equal((await shared.fetch(request(ENDPOINT), owner)).status, 404);
    assert.equal((await shared.fetch(request('check'), owner)).status, 200);
  } finally {
    await unregisterOfficial();
    await ctx.fiber.dispose();
  }
});
