import { BudgetError, calculateBudget, routedPolicy } from './budget.js';

export const PACKAGE = '@local/model-context-budget';
export const CHANNEL = '/api';
export const ENDPOINT = 'local-model-context-budget/budget';
export const RPC_PATH = `${CHANNEL}/${ENDPOINT}`;
// Both supported runtimes recognize the dotted associated-service inject key.
export const inject = ['connection', 'connection.authentication', 'llm', 'agents', 'agentPresets', 'tools'];
const BASIC = '@deepseek-ai/dsh-compaction-basic';
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const messageOf = error => error instanceof Error ? error.message : String(error);

// No Agent is activated, resumed, intercepted, or compacted by this controller.
export function createBudgetController(ctx) {
  function policyConfig(agent) {
    const engine = ctx.agentPresets.serviceFor(agent, 'compaction');
    const compositions = ctx.agentPresets.inspectCompositions(agent.ctx);
    if (!engine || engine.constructor.name !== 'BasicCompactionEngine'
      || !compositions.some(entry => entry.modules.some(module => module.moduleName === BASIC))) {
      throw new BudgetError('policy', '所选 Agent preset 未挂载可识别的官方 BasicCompactionEngine，不能确定计算口径。');
    }
    return engine.config;
  }

  async function read(sessionId, signal) {
    signal?.throwIfAborted();
    const agent = ctx.agents.get(sessionId);
    if (!agent) throw new BudgetError('session', '当前会话没有已加载的 Agent。请返回会话打开后再刷新；本插件不会恢复会话。');
    const selected = agent.model.current();
    if (!selected?.provider || !selected?.model) throw new BudgetError('selection', '当前会话尚未选择模型。');
    const presetId = ctx.agentPresets.composedPreset(agent.ctx) ?? null;
    let config;
    let policyError = null;
    try { config = policyConfig(agent); }
    catch (error) { policyError = messageOf(error); }

    const registered = ctx.llm.listProviders().toSorted((a, b) =>
      Number(b.id === selected.provider) - Number(a.id === selected.provider));
    const providers = await Promise.all(registered.map(async ({ id, name }) => {
      let offered = [];
      let error = null;
      try { offered = await ctx.llm.listModels(id); }
      catch (failure) { error = messageOf(failure); }
      signal?.throwIfAborted();
      // A catalog is advisory: the active route can still resolve outside it.
      if (id === selected.provider && !offered.some(model => model.id === selected.model)) {
        offered = [...offered, { id: selected.model }];
      }
      const models = await Promise.all(offered.map(async model => {
        let info;
        let policy = null;
        let budget = null;
        let budgetError = policyError;
        try { info = await ctx.llm.resolveModelInfo(id, model.id, signal); }
        catch (failure) { budgetError ??= messageOf(failure); }
        signal?.throwIfAborted();
        const contextWindow = info?.context?.contextWindow ?? null;
        const defaultOutputTokens = info ? info.defaultMaxTokens ?? 0 : null;
        if (config) {
          try {
            policy = routedPolicy(config, id, model.id);
            if (info) budget = calculateBudget(contextWindow, defaultOutputTokens, policy);
          } catch (failure) { budgetError = messageOf(failure); }
        }
        return {
          id: model.id, name: info?.name ?? model.name ?? model.id,
          contextWindow, defaultOutputTokens, policy, budget, budgetError,
        };
      }));
      return { id, name, error, models };
    }));

    signal?.throwIfAborted();
    const latest = agent.model.current();
    if (ctx.agents.get(sessionId) !== agent || latest?.provider !== selected.provider
      || latest?.model !== selected.model || latest?.reasoningEffort !== selected.reasoningEffort
      || (ctx.agentPresets.composedPreset(agent.ctx) ?? null) !== presetId) {
      throw new BudgetError('stale', '读取期间会话选择或 preset 发生变化，请刷新后重试。');
    }
    return { sessionId, selected, presetId, policyError, providers };
  }

  return { read };
}

export function apply(ctx) {
  const controller = createBudgetController(ctx);
  // Exact Fetch routes coexist with the gateway's sole /api interceptor.
  ctx.effect(() => ctx.connection.fetch.register({
    path: RPC_PATH, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const admission = ctx.connection.admit(request);
      if ('rejection' in admission) return new Response('unauthorized', { status: admission.rejection });
      const mediaType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
      if (mediaType !== 'application/json') return new Response('content type must be application/json', { status: 415 });
      let envelope;
      try { envelope = await request.json(); }
      catch { return new Response('body is not JSON', { status: 400 }); }
      if (!record(envelope) || typeof envelope.rpcId !== 'string' || !envelope.rpcId) {
        return new Response('invalid RPC envelope', { status: 400 });
      }
      const respond = result => Response.json({ type: 'server-response', rpcId: envelope.rpcId, result });
      if (admission.peer.principal.kind !== 'owner') return respond({
        ok: false, error: { code: 'budget/forbidden', message: '此操作仅供已认证的 owner 使用。', details: {} },
      });
      const payload = envelope.payload;
      try {
        if (envelope.type !== 'client-request' || envelope.method !== ENDPOINT || !record(payload)
          || typeof payload.sessionId !== 'string' || !payload.sessionId) {
          throw new BudgetError('request', '无效 RPC 请求或缺少当前会话 ID。');
        }
        if (payload.action !== 'read') throw new BudgetError('request', '此操作仅支持读取模型预算。');
        const value = await controller.read(payload.sessionId, request.signal);
        return respond({ ok: true, value });
      } catch (error) {
        return respond({ ok: false, error: { code: `budget/${error?.code ?? 'error'}`, message: messageOf(error), details: {} } });
      }
    },
  }));
  ctx.effect(() => ctx.tools.register({
    name: 'model_context_budget',
    description: '按已注册供应商查询模型的生效上下文窗口、默认请求输出预留，以及当前会话预设的压缩阈值和近期对话预算（检查点引用或原文保留）。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['action'],
      properties: {
        action: { type: 'string', enum: ['read'] },
      },
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args, exec) {
      if (!exec.agent) throw new BudgetError('session', '只读预算查询需要当前会话。');
      if (args.action !== 'read') throw new BudgetError('request', '此操作仅支持读取模型预算。');
      return controller.read(exec.agent.id, exec.signal);
    },
  }));
}
