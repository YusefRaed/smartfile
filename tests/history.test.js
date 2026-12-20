import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS } from '../js/config.js';
import { limitsFor } from '../js/domain.js';
import { timeLeft, historySummary, planOf } from '../js/historyRules.js';
import { HISTORY, historyFor, FAILED_HOURS, EDITOR as SERVER_EDITOR, editorUnlimited } from '../server/limits.js';
import { EDITOR } from '../js/config.js';
import { stepCost, isLockedMode, isUnlimited } from '../js/editBudget.js';

test('free users keep 2 files for 48 hours, VIP keeps 50 with no time limit', () => {
  assert.deepEqual(HISTORY.free, { files: 2, hours: 48 });
  assert.deepEqual(HISTORY.vip, { files: 50, hours: null });
  assert.equal(FAILED_HOURS, 48);
});
test('server and browser agree on the history rules', () => {
  assert.equal(LIMITS.free.history, HISTORY.free.files);
  assert.equal(LIMITS.free.historyHours, HISTORY.free.hours);
  assert.equal(LIMITS.vip.history, HISTORY.vip.files);
  assert.equal(LIMITS.vip.historyHours, HISTORY.vip.hours);
  assert.equal(limitsFor('user').history_hours, 48);
  assert.equal(limitsFor('vip').history_limit, 50);
  assert.equal(limitsFor('admin').history_limit, 50);
});
test('historyFor treats vip and admin the same, everyone else as free', () => {
  assert.equal(historyFor('vip'), HISTORY.vip);
  assert.equal(historyFor('admin'), HISTORY.vip);
  assert.equal(historyFor('user'), HISTORY.free);
  assert.equal(historyFor(undefined), HISTORY.free);
  assert.equal(planOf('admin'), 'vip');
});
test('timeLeft counts down to the deletion time', () => {
  const t0 = Date.parse('2026-12-17T10:00:00Z');
  const at = (ms) => timeLeft(new Date(t0).toISOString(), 48, t0 + ms);
  assert.equal(at(0), '48 h 0 min');
  assert.equal(at(17 * 3600000), '31 h 0 min');
  assert.equal(at(47 * 3600000 + 30 * 60000), '30 min');
  assert.equal(at(48 * 3600000), 'expired');
  assert.equal(at(60 * 3600000), 'expired');
  assert.equal(timeLeft(new Date(t0).toISOString(), null, t0), null);
});
test('historySummary tells free users about the 48 hour deletion', () => {
  assert.match(historySummary(limitsFor('user')), /last 2 files are kept for 48 hours/);
  assert.match(historySummary(limitsFor('vip')), /last 50 files are kept\./);
});

test('editor rules: server and browser agree, free users lose the VIP tools', () => {
  assert.deepEqual(EDITOR, SERVER_EDITOR);
  assert.equal(EDITOR.freeChars, 30);
  for (const m of ['draw', 'highlight', 'underline', 'strike', 'image', 'erase']) { assert.equal(isLockedMode('user', m), true, m); assert.equal(isLockedMode('vip', m), false, m); assert.equal(isLockedMode('admin', m), false, m); }
  for (const m of ['text', 'add']) assert.equal(isLockedMode('user', m), false, m);
  assert.equal(isUnlimited('vip'), true); assert.equal(editorUnlimited('user'), false);
});
test('stepCost counts every deleted and added character, spaces included', () => {
  assert.equal(stepCost('hello', 'hello'), 0);
  assert.equal(stepCost('hello', 'hellox'), 1);
  assert.equal(stepCost('hello', 'hell'), 1);
  assert.equal(stepCost('hello world', 'hello  world'), 1);
  assert.equal(stepCost('cat', 'dog'), 6);
  assert.equal(stepCost('the quick fox', 'the fox'), 6);
  assert.equal(stepCost('abc', ''), 3);
  assert.equal(stepCost('', 'pasted text'), 11);
  assert.equal(stepCost('aXb', 'aYYb'), 3);
});
