// Arithmetic contract: DSH 0.4.0-rc.1 compaction-basic/src/config.ts (resolveCompactSpec).
// Inputs come from the mounted preset's resolved policy, never local defaults.
export class BudgetError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function validatePolicy(policy) {
  if (!policy || !Number.isFinite(policy.thresholdRatio)
    || policy.thresholdRatio <= 0 || policy.thresholdRatio > 1) {
    throw new BudgetError('policy', '无法确定官方 thresholdRatio；必须处于 (0, 1]。');
  }
  if (!Number.isSafeInteger(policy.headroomTokens) || policy.headroomTokens < 0) {
    throw new BudgetError('policy', '无法确定官方 headroomTokens；必须是非负安全整数。');
  }
  if (typeof policy.retainTail !== 'boolean') {
    throw new BudgetError('policy', '无法确定官方 retainTail；官方压缩策略必须声明近期对话的保留形式。');
  }
  if (policy.retainTail === false) {
    if (!Number.isSafeInteger(policy.quoteTokens) || policy.quoteTokens < 0) {
      throw new BudgetError('policy', '无法确定有效的官方 quoteTokens。');
    }
    if (!Number.isFinite(policy.quoteRatio) || policy.quoteRatio <= 0 || policy.quoteRatio > 1) {
      throw new BudgetError('policy', '无法确定有效的官方 quoteRatio。');
    }
    return;
  }
  if (policy.retainTokens !== undefined) {
    if (!Number.isSafeInteger(policy.retainTokens) || policy.retainTokens < 0) {
      throw new BudgetError('policy', '官方 retainTokens 无效。');
    }
  } else if (!Number.isFinite(policy.retainRatio) || policy.retainRatio <= 0
    || policy.retainRatio >= policy.thresholdRatio) {
    throw new BudgetError('policy', '无法确定有效的官方 retainRatio。');
  }
}

export function calculateBudget(contextWindow, outputTokens, policy) {
  validatePolicy(policy);
  if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) {
    throw new BudgetError('window', 'contextWindow 必须是正安全整数。');
  }
  if (!Number.isSafeInteger(outputTokens) || outputTokens < 0) {
    throw new BudgetError('output', '模型默认请求输出预留无法确定，不能计算预算。');
  }
  const messageBudgetTokens = contextWindow - outputTokens;
  // RC1 prices pressure from the full window: the routed output reservation O
  // only scales a retainTail ratio, never the trigger threshold.
  const pressureBudgetTokens = contextWindow - policy.headroomTokens;
  if (pressureBudgetTokens <= 0) {
    throw new BudgetError('budget', '窗口扣除压缩余量 headroomTokens 后没有有效压力预算。');
  }
  const thresholdTokens = Math.floor(Math.min(contextWindow * policy.thresholdRatio, pressureBudgetTokens));
  const budget = { contextWindow, outputTokens, messageBudgetTokens, pressureBudgetTokens, thresholdTokens };
  if (policy.retainTail === false) {
    return { ...budget, quoteTokens: Math.min(policy.quoteTokens, Math.floor(contextWindow * policy.quoteRatio)) };
  }
  let retainTokens = policy.retainTokens;
  if (retainTokens === undefined) {
    if (messageBudgetTokens <= 0) {
      throw new BudgetError('budget', '窗口扣除默认请求输出预留后没有消息预算，不能按比例计算原文保留量。');
    }
    retainTokens = Math.floor(messageBudgetTokens * policy.retainRatio);
  }
  if (retainTokens >= thresholdTokens) {
    throw new BudgetError('retention', '近期原文保留预算必须小于压缩阈值。');
  }
  return { ...budget, retainTokens };
}

export function routedPolicy(config, provider, model) {
  const overrides = config.modelPolicies.filter(entry => entry.provider === provider && entry.model === model);
  if (overrides.length > 1) throw new BudgetError('policy', '存在重复的官方模型压缩策略，计算口径不确定。');
  const override = overrides[0];
  const retainTail = override?.retainTail ?? config.retainTail;
  const policy = {
    thresholdRatio: override?.thresholdRatio ?? config.thresholdRatio,
    headroomTokens: override?.headroomTokens ?? config.headroomTokens,
    retainTail,
    auto: config.auto,
    exactOverride: override !== undefined,
  };
  if (retainTail === false) {
    policy.quoteTokens = override?.quoteTokens ?? config.quoteTokens;
    policy.quoteRatio = override?.quoteRatio ?? config.quoteRatio;
  } else {
    const retention = override?.retainTokens !== undefined || override?.retainRatio !== undefined ? override : config;
    if (retention.retainTokens !== undefined) policy.retainTokens = retention.retainTokens;
    else policy.retainRatio = retention.retainRatio;
  }
  validatePolicy(policy);
  return policy;
}
