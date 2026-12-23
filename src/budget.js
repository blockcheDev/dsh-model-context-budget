// Arithmetic contract: DSH compaction-basic/src/config.ts (resolveCompactSpec).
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
  const pressureBudgetTokens = messageBudgetTokens - policy.headroomTokens;
  if (messageBudgetTokens <= 0 || pressureBudgetTokens <= 0) {
    throw new BudgetError('budget', '窗口扣除请求输出预留 O 与压缩 headroom B 后没有有效压力预算。');
  }
  const thresholdTokens = Math.floor(Math.min(contextWindow * policy.thresholdRatio, pressureBudgetTokens));
  const budget = { contextWindow, outputTokens, messageBudgetTokens, pressureBudgetTokens, thresholdTokens };
  if (policy.retainTail === false) {
    return { ...budget, quoteTokens: Math.min(policy.quoteTokens, Math.floor(contextWindow * policy.quoteRatio)) };
  }
  const retainTokens = policy.retainTokens === undefined
    ? Math.floor(messageBudgetTokens * policy.retainRatio) : policy.retainTokens;
  if (retainTokens >= thresholdTokens) {
    throw new BudgetError('retention', '近期原文保留预算必须小于压缩阈值。');
  }
  return { ...budget, retainTokens };
}

export function routedPolicy(config, provider, model) {
  const overrides = config.modelPolicies.filter(entry => entry.provider === provider && entry.model === model);
  if (overrides.length > 1) throw new BudgetError('policy', '存在重复的官方模型压缩策略，计算口径不确定。');
  const override = overrides[0];
  // 0.3 always kept an original tail and has no retainTail key in its resolved config.
  const retainTail = override?.retainTail ?? config.retainTail ?? true;
  const policy = {
    thresholdRatio: override?.thresholdRatio ?? config.thresholdRatio,
    headroomTokens: override?.headroomTokens ?? config.headroomTokens,
    retainTail,
    auto: config.auto,
    exactOverride: override !== undefined,
  };
  if (retainTail) {
    const retention = override?.retainTokens !== undefined || override?.retainRatio !== undefined ? override : config;
    if (retention.retainTokens !== undefined) policy.retainTokens = retention.retainTokens;
    else policy.retainRatio = retention.retainRatio;
  } else {
    policy.quoteTokens = override?.quoteTokens ?? config.quoteTokens;
    policy.quoteRatio = override?.quoteRatio ?? config.quoteRatio;
  }
  validatePolicy(policy);
  return policy;
}
