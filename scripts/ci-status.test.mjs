import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertCIStatus } from './ci-status.mjs';

function results(full, result, desktopResult = 'skipped') {
  return {
    changes: { result: 'success', outputs: { full } },
    validate: { result }, package: { result },
    'package-desktop': { result: desktopResult },
    assemble: { result },
  };
}

test('accept complete validation, release tag desktop packaging, and deliberately skipped docs builds', () => {
  assert.doesNotThrow(() => assertCIStatus(results('true', 'success', 'skipped'), false));
  assert.doesNotThrow(() => assertCIStatus(results('true', 'success', 'success'), true));
  assert.doesNotThrow(() => assertCIStatus(results('false', 'skipped', 'skipped'), false));
});
test('failed, cancelled, missing and unexpectedly skipped required jobs fail closed', () => {
  for (const name of ['changes', 'validate', 'package', 'assemble']) {
    for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
      const needs = results('true', 'success', 'skipped');
      needs[name].result = result;
      assert.throws(() => assertCIStatus(needs, false), `${name}: ${result}`);
    }
  }
  for (const result of ['failure', 'cancelled', 'skipped', undefined]) {
    const needs = results('true', 'success', 'success');
    needs['package-desktop'].result = result;
    assert.throws(() => assertCIStatus(needs, true), `tag package-desktop: ${result}`);
  }
  assert.throws(() => assertCIStatus(results('true', 'success', 'failure'), false));
  assert.throws(() => assertCIStatus(results('false', 'skipped', 'skipped'), true));
});
test('docs bypass requires an explicit, successful classification', () => {
  for (const full of ['', undefined, 'unknown']) {
    assert.throws(() => assertCIStatus(results(full, 'skipped'), false));
  }
  const needs = results('false', 'skipped');
  needs.changes.result = 'failure';
  assert.throws(() => assertCIStatus(needs, false));
  assert.throws(() => assertCIStatus({}, false));
});
