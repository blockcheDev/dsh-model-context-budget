import test from 'node:test';
import assert from 'node:assert/strict';
import { BudgetError, calculateBudget, routedPolicy } from '../src/budget.js';

const defaults = { thresholdRatio: 0.9, headroomTokens: 32_768, retainTail: true, retainRatio: 0.16 };
const quotes = { thresholdRatio: 0.9, headroomTokens: 32_768, retainTail: false, quoteTokens: 32_768, quoteRatio: 0.16 };

test('RC1 默认口径：窗口比例决定压缩阈值，输出预留不参与阈值，原文保留比例基于消息预算', () => {
  assert.deepEqual(calculateBudget(1_000_000, 128_000, defaults), {
    contextWindow: 1_000_000, outputTokens: 128_000, messageBudgetTokens: 872_000,
    pressureBudgetTokens: 967_232, thresholdTokens: 900_000, retainTokens: 139_520,
  });
});

test('压力预算低于比例阈值时使用压力预算；输出预留只影响按比例的原文保留量', () => {
  const low = calculateBudget(300_000, 0, defaults);
  assert.equal(low.thresholdTokens, 267_232);
  assert.equal(low.retainTokens, 48_000);
  const highOutput = calculateBudget(300_000, 250_000, defaults);
  assert.equal(highOutput.thresholdTokens, 267_232);
  assert.equal(highOutput.retainTokens, 8_000);
  assert.equal(calculateBudget(100_000, 120_000, { ...defaults, retainTokens: 1000 }).retainTokens, 1000);
});

test('精确 provider/model 覆盖可切换保留形式，不改原始官方策略', () => {
  const config = {
    thresholdRatio: 0.9, headroomTokens: 32_768, retainTail: true, retainTokens: 20_000, auto: false,
    modelPolicies: [{ provider: 'gateway', model: 'small', thresholdRatio: 0.7, headroomTokens: 4096, retainRatio: 0.1 }],
  };
  const original = structuredClone(config);
  const policy = routedPolicy(config, 'gateway', 'small');
  assert.equal(policy.retainTail, true);
  assert.equal(policy.retainTokens, undefined);
  assert.equal(policy.retainRatio, 0.1);
  assert.equal(policy.auto, false);
  assert.equal(calculateBudget(18_192, 4096, policy).thresholdTokens, 12_734);
  assert.equal(calculateBudget(18_192, 4096, policy).retainTokens, 1_409);
  assert.equal(routedPolicy(config, 'another', 'small').retainTokens, 20_000);
  assert.deepEqual(config, original);
});

test('检查点引用取绝对上限和整个窗口比例的较小值，不受输出预留影响', () => {
  assert.deepEqual(calculateBudget(1_000_000, 128_000, quotes), {
    contextWindow: 1_000_000, outputTokens: 128_000, messageBudgetTokens: 872_000,
    pressureBudgetTokens: 967_232, thresholdTokens: 900_000, quoteTokens: 32_768,
  });
  for (const outputTokens of [0, 24_000]) {
    assert.equal(calculateBudget(100_003, outputTokens, quotes).quoteTokens, 16_000);
  }
  // RC1 only rejects a window at or below O for a proportional original tail.
  assert.equal(calculateBudget(100_000, 120_000, quotes).thresholdTokens, 67_232);
});

test('检查点引用不受旧尾部约束；固定上限为零时不引用', () => {
  const policy = { ...quotes, thresholdRatio: 0.1, quoteRatio: 1 };
  const budget = calculateBudget(100_000, 0, policy);
  assert.equal(budget.thresholdTokens, 10_000);
  assert.equal(budget.quoteTokens, 32_768);
  assert.equal(calculateBudget(100_000, 0, { ...policy, quoteTokens: 0 }).quoteTokens, 0);
  assert.throws(() => calculateBudget(100_000, 0, { ...policy, retainTail: true }), { code: 'policy' });
});

test('按精确路由分别继承两个引用上限，也可双向切换近期对话模式', () => {
  const config = {
    ...quotes, auto: true,
    modelPolicies: [
      { provider: 'gateway', model: 'cap', quoteTokens: 0 },
      { provider: 'gateway', model: 'ratio', quoteRatio: 0.04 },
      { provider: 'gateway', model: 'tail', retainTail: true, retainTokens: 9000 },
    ],
  };
  const original = structuredClone(config);
  const settings = (provider, model) => {
    const { retainTail, quoteTokens, quoteRatio, retainTokens } = routedPolicy(config, provider, model);
    return { retainTail, quoteTokens, quoteRatio, retainTokens };
  };
  assert.deepEqual(settings('gateway', 'cap'), {
    retainTail: false, quoteTokens: 0, quoteRatio: 0.16, retainTokens: undefined,
  });
  assert.deepEqual(settings('gateway', 'ratio'), {
    retainTail: false, quoteTokens: 32_768, quoteRatio: 0.04, retainTokens: undefined,
  });
  assert.deepEqual(settings('other', 'cap'), {
    retainTail: false, quoteTokens: 32_768, quoteRatio: 0.16, retainTokens: undefined,
  });
  assert.deepEqual(settings('gateway', 'tail'), {
    retainTail: true, quoteTokens: undefined, quoteRatio: undefined, retainTokens: 9000,
  });
  const switched = routedPolicy({ ...config, retainTail: true,
    modelPolicies: [{ provider: 'gateway', model: 'cap', retainTail: false }],
  }, 'gateway', 'cap');
  assert.equal(switched.retainTail, false);
  assert.equal(switched.quoteTokens, 32_768);
  assert.equal(switched.quoteRatio, 0.16);
  assert.equal(calculateBudget(100_000, 0, switched).quoteTokens, 16_000);
  assert.deepEqual(config, original);
});

test('压力耗尽、保留量达到阈值、无效窗口和输出预留均不能计算预算', () => {
  const fails = (operation, code) => assert.throws(operation, error => error instanceof BudgetError && error.code === code);
  fails(() => calculateBudget(32_768, 0, defaults), 'budget');
  fails(() => calculateBudget(100_000, 100_000, defaults), 'budget');
  fails(() => calculateBudget(64_000, 0, { ...defaults, retainTokens: 40_000 }), 'retention');
  fails(() => calculateBudget(Number.MAX_SAFE_INTEGER + 1, 0, defaults), 'window');
  fails(() => calculateBudget(1_000_000, 0.5, defaults), 'output');
  fails(() => calculateBudget(1_000_000, 0, { ...quotes, quoteTokens: undefined }), 'policy');
  fails(() => calculateBudget(1_000_000, 0, { ...quotes, quoteRatio: 0 }), 'policy');
  fails(() => calculateBudget(1_000_000, 0, { ...defaults, retainTail: undefined }), 'policy');
});
