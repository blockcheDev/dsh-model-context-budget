import test from 'node:test';
import assert from 'node:assert/strict';
import { BudgetError, calculateBudget, routedPolicy } from '../src/budget.js';

const defaults = { thresholdRatio: 0.8, headroomTokens: 65_536, retainRatio: 0.16 };

test('官方默认口径：窗口比例决定压缩阈值，保留比例基于消息预算', () => {
  assert.deepEqual(calculateBudget(1_000_000, 128_000, defaults), {
    contextWindow: 1_000_000, outputTokens: 128_000, messageBudgetTokens: 872_000,
    pressureBudgetTokens: 806_464, thresholdTokens: 800_000, retainTokens: 139_520,
  });
});

test('压力预算低于比例阈值时使用压力预算，无声明输出预留仍扣除 headroom', () => {
  const budget = calculateBudget(300_000, 0, defaults);
  assert.equal(budget.thresholdTokens, 234_464);
  assert.equal(budget.retainTokens, 48_000);
});

test('精确 provider/model 覆盖可切换保留形式，不改原始官方策略', () => {
  const config = {
    thresholdRatio: 0.8, headroomTokens: 65_536, retainTokens: 20_000, auto: false,
    modelPolicies: [{ provider: 'gateway', model: 'small', thresholdRatio: 0.7, headroomTokens: 4096, retainRatio: 0.1 }],
  };
  const original = structuredClone(config);
  const policy = routedPolicy(config, 'gateway', 'small');
  assert.equal(policy.retainTokens, undefined);
  assert.equal(policy.retainRatio, 0.1);
  assert.equal(policy.auto, false);
  assert.equal(calculateBudget(18_192, 4096, policy).thresholdTokens, 10_000);
  assert.equal(routedPolicy(config, 'another', 'small').retainTokens, 20_000);
  assert.deepEqual(config, original);
});

test('预算耗尽、保留量达到阈值、无效窗口和输出预留均不能计算预算', () => {
  const fails = (operation, code) => assert.throws(operation, error => error instanceof BudgetError && error.code === code);
  fails(() => calculateBudget(193_536, 128_000, defaults), 'budget');
  fails(() => calculateBudget(105_536, 0, { ...defaults, retainTokens: 40_000 }), 'retention');
  fails(() => calculateBudget(Number.MAX_SAFE_INTEGER + 1, 0, defaults), 'window');
  fails(() => calculateBudget(1_000_000, 0.5, defaults), 'output');
});
