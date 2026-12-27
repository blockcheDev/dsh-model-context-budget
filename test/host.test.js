import test from 'node:test';
import assert from 'node:assert/strict';
import { ENDPOINT, RPC_PATH, apply, createBudgetController } from '../src/host.js';

const BASIC = '@deepseek-ai/dsh-compaction-basic';
class BasicCompactionEngine {
  config = {
    thresholdRatio: 0.9, headroomTokens: 32_768, retainTail: false, retainRatio: 0.16,
    quoteRatio: 0.16, quoteTokens: 32_768, auto: true,
    modelPolicies: [{ provider: 'gateway', model: 'sol', thresholdRatio: 0.75 }],
  };
}

function fixture({
  provider = 'gateway', model = 'sol', hasPolicy = true, policyConfig,
  listModels = async id => [{ id: 'sol', name: `${id} catalog` }],
  resolveModelInfo = async id => ({
    name: `${id} effective model`, context: { contextWindow: 1_000_000 },
    ...(id === 'gateway' ? { defaultMaxTokens: 128_000 } : {}),
  }),
} = {}) {
  let selected = { provider, model };
  const agent = { id: 'session-1', ctx: {}, model: { current: () => ({ ...selected }) } };
  const engine = new BasicCompactionEngine();
  if (policyConfig) engine.config = policyConfig;
  let fetchRoute;
  let tool;
  const ctx = {
    agents: { get: id => id === agent.id ? agent : undefined },
    agentPresets: {
      serviceFor: () => hasPolicy ? engine : undefined,
      composedPreset: () => 'dev',
      inspectCompositions: () => [{ modules: [{ moduleName: BASIC }] }],
    },
    llm: {
      listProviders: () => [{ id: 'other', name: 'Other' }, { id: 'gateway', name: 'Gateway' }],
      listModels, resolveModelInfo,
    },
    connection: {
      admit(request) { return { peer: { principal: { kind: request.headers.get('x-test-peer') } } }; },
      fetch: {
        register(route) {
          assert.equal(route.path, RPC_PATH);
          fetchRoute = route.fetch;
          return () => {};
        },
      },
      rpc: { intercept() { throw new Error('connection: shared RPC channel "/api" already has an interceptor'); } },
    },
    tools: { register(definition) { tool = definition; return () => {}; } },
    effect: operation => operation(),
  };
  apply(ctx);
  return {
    ctx, agent, tool, controller: createBudgetController(ctx),
    changeSelection: next => { selected = next; },
    async rpc(payload, { signal, principal = 'owner' } = {}) {
      const response = await fetchRoute(new Request(`http://localhost${RPC_PATH}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-test-peer': principal },
        body: JSON.stringify({ type: 'client-request', rpcId: 'test-budget', method: ENDPOINT, payload }), signal,
      }));
      return (await response.json()).result;
    },
  };
}

const codeIs = code => error => error.code === code;

test('按已注册供应商分组且当前供应商优先，模型使用生效窗口、输出预留和精确策略', async () => {
  const f = fixture();
  const view = await f.controller.read(f.agent.id);
  assert.deepEqual(view, {
    sessionId: f.agent.id, selected: { provider: 'gateway', model: 'sol' }, presetId: 'dev', policyError: null,
    providers: [
      {
        id: 'gateway', name: 'Gateway', error: null,
        models: [{
          id: 'sol', name: 'gateway effective model', contextWindow: 1_000_000, defaultOutputTokens: 128_000,
          policy: { thresholdRatio: 0.75, headroomTokens: 32_768, retainTail: false, quoteTokens: 32_768, quoteRatio: 0.16, auto: true, exactOverride: true },
          budget: {
            contextWindow: 1_000_000, outputTokens: 128_000, messageBudgetTokens: 872_000,
            pressureBudgetTokens: 967_232, thresholdTokens: 750_000, quoteTokens: 32_768,
          },
          budgetError: null,
        }],
      }, {
        id: 'other', name: 'Other', error: null,
        models: [{
          id: 'sol', name: 'other effective model', contextWindow: 1_000_000, defaultOutputTokens: 0,
          policy: { thresholdRatio: 0.9, headroomTokens: 32_768, retainTail: false, quoteTokens: 32_768, quoteRatio: 0.16, auto: true, exactOverride: false },
          budget: {
            contextWindow: 1_000_000, outputTokens: 0, messageBudgetTokens: 1_000_000,
            pressureBudgetTokens: 967_232, thresholdTokens: 900_000, quoteTokens: 32_768,
          },
          budgetError: null,
        }],
      },
    ],
  });
});

test('工具和 RPC 按路由返回生效的近期对话模式，不把引用额度标作原文', async () => {
  const f = fixture({ policyConfig: {
    thresholdRatio: 0.9, headroomTokens: 32_768, retainTail: false,
    quoteTokens: 32_768, quoteRatio: 0.16, retainRatio: 0.16, auto: true,
    modelPolicies: [{ provider: 'gateway', model: 'sol', retainTail: true, retainTokens: 8192 }],
  } });
  const args = { action: 'read' };
  const view = await f.tool.execute(args, { agent: f.agent });
  const [rendered] = f.tool.output.render(args, view);
  assert.deepEqual(JSON.parse(rendered.text), (await f.rpc({ ...args, sessionId: f.agent.id })).value);
  const [tail, quote] = view.providers.map(provider => provider.models[0]);
  assert.equal(tail.policy.retainTail, true);
  assert.equal(tail.policy.exactOverride, true);
  assert.equal(tail.budget.retainTokens, 8192);
  assert.equal(tail.budget.thresholdTokens, 900_000);
  assert.equal(Object.hasOwn(tail.budget, 'quoteTokens'), false);
  assert.equal(quote.policy.retainTail, false);
  assert.equal(quote.policy.exactOverride, false);
  assert.equal(quote.budget.quoteTokens, 32_768);
  assert.equal(quote.budget.thresholdTokens, 900_000);
  assert.equal(Object.hasOwn(quote.budget, 'retainTokens'), false);
});

test('当前模型不在目录中时仍解析，并保留供应商的目录顺序', async () => {
  const f = fixture({ model: 'active' });
  const { providers } = await f.controller.read(f.agent.id);
  assert.deepEqual(providers[0].models.map(row => row.id), ['sol', 'active']);
  assert.equal(providers[0].models[1].contextWindow, 1_000_000);
  assert.deepEqual(providers[1].models.map(row => row.id), ['sol']);
});

test('目录错误不影响其他供应商，当前目录无法读取仍补查当前模型', async () => {
  for (const failed of ['gateway', 'other']) {
    const f = fixture({
      listModels: async id => {
        if (id === failed) throw new Error(`${id} catalog failed`);
        return [{ id: 'sol', name: 'Catalog model' }];
      },
    });
    const { providers: [current, other] } = await f.controller.read(f.agent.id);
    assert.equal(current.error, failed === 'gateway' ? 'gateway catalog failed' : null);
    assert.equal(current.models[0].contextWindow, 1_000_000);
    assert.equal(other.error, failed === 'other' ? 'other catalog failed' : null);
    assert.equal(other.models.length, failed === 'other' ? 0 : 1);
  }
});

test('模型元数据错误只影响相应行，缺少生效窗口时不使用目录值', async () => {
  const signal = new AbortController().signal;
  const f = fixture({
    listModels: async () => [
      { id: 'sol', name: 'Catalog name', contextWindow: 2_000_000, maxTokens: 99_000 },
      { id: 'other', name: 'Other model', contextWindow: 3_000_000, maxTokens: 99_000 },
    ],
    resolveModelInfo: async (id, model, receivedSignal) => {
      assert.equal(receivedSignal, signal);
      if (id === 'gateway' && model === 'sol') throw new Error('metadata failed');
      return { name: 'Resolved', ...(id === 'other' ? { context: { contextWindow: 1_000_000 } } : {}) };
    },
  });
  const { providers: [current, other] } = await f.controller.read(f.agent.id, signal);
  assert.deepEqual(current.models.map(row => [row.name, row.contextWindow, row.defaultOutputTokens, row.budget]), [
    ['Catalog name', null, null, null], ['Resolved', null, 0, null],
  ]);
  assert.equal(current.models[0].budgetError, 'metadata failed');
  assert.match(current.models[1].budgetError, /contextWindow/);
  assert.equal(other.models[0].budget.thresholdTokens, 900_000);
});

test('无官方压缩策略时仍显示模型的生效值', async () => {
  const f = fixture({ hasPolicy: false });
  const { policyError, providers } = await f.controller.read(f.agent.id);
  assert.match(policyError, /BasicCompactionEngine/);
  const row = providers[0].models[0];
  assert.equal(row.contextWindow, 1_000_000);
  assert.equal(row.defaultOutputTokens, 128_000);
  assert.equal(row.policy, null);
  assert.equal(row.budget, null);
  assert.equal(row.budgetError, policyError);
});

test('仅列出已注册供应商，不恢复未加载会话', async () => {
  const f = fixture({ provider: 'removed' });
  const view = await f.controller.read(f.agent.id);
  assert.equal(view.selected.provider, 'removed');
  assert.deepEqual(view.providers.map(provider => provider.id), ['other', 'gateway']);
  await assert.rejects(f.controller.read('inactive-session'), codeIs('session'));
});

test('读取期间模型选择变更或请求取消时不返回旧结果', async () => {
  const changed = fixture({ listModels: async () => {
    changed.changeSelection({ provider: 'gateway', model: 'new' });
    return [];
  } });
  await assert.rejects(changed.controller.read(changed.agent.id), codeIs('stale'));
  const abort = new AbortController();
  const aborted = fixture({ resolveModelInfo: async () => {
    abort.abort();
    throw new Error('interrupted');
  } });
  await assert.rejects(aborted.controller.read(aborted.agent.id, abort.signal), { name: 'AbortError' });
});

test('工具与 owner RPC 使用相同的只读查询，并拒绝旧操作和非 owner Peer', async () => {
  const f = fixture();
  assert.deepEqual(f.tool.parameters.properties, { action: { type: 'string', enum: ['read'] } });
  const exec = { agent: f.agent };
  const request = { sessionId: f.agent.id, action: 'read' };
  const ui = await f.rpc(request);
  assert.equal(ui.ok, true);
  assert.deepEqual(await f.tool.execute({ action: 'read' }, exec), ui.value);
  for (const action of ['preview', 'save']) {
    assert.equal((await f.rpc({ ...request, action })).error.code, 'budget/request');
    await assert.rejects(f.tool.execute({ action }, exec), codeIs('request'));
  }
  assert.equal((await f.rpc(request, { principal: 'guest' })).error.code, 'budget/forbidden');
});
