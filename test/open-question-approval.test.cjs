'use strict';

// An approval prompt reported by the engine (PermissionRequest, PermissionResolved)
// holds everything the app would type: the Return that ends a delivery would
// approve the action.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { OpenQuestionTracker, forgetExitedTerminals, menuStatus } = loadTs('src/shared/openQuestion.ts');
const { canDeliverToAgent } = loadTs('src/shared/contextTriggerDecide.ts');
const { canSendNowMidTurn } = loadTs('src/renderer/src/hooks/queueDelivery.ts');
const { WorkerWakeWatchdog } = loadTs('src/main/workerWake.ts');
const { HookProofRecord } = loadTs('src/main/hookProof.ts');

const HOUR = 3_600_000;
const waiting = () => {
  const t = new OpenQuestionTracker();
  t.note('bob', 'PermissionRequest', 'write_file');
  return t;
};

test('nothing is delivered between the request and its answer, however long the silence', () => {
  const t = waiting();
  assert.equal(t.needsApproval('bob'), true);
  for (const status of ['idle', 'sleeping', 'looping', 'compacting']) {
    assert.equal(canDeliverToAgent(status, 3 * HOUR, 12_000, t.isOpen('bob')), false, status);
  }
  assert.equal(canSendNowMidTurn('working', 'claude', t.isOpen('bob')), false);

  t.note('bob', 'PermissionResolved', 'write_file');
  assert.equal(canDeliverToAgent('idle', 0, 12_000, t.isOpen('bob')), true);
});

test('each proof that the prompt is gone clears it', () => {
  for (const event of ['PermissionResolved', 'UserPromptSubmit', 'SessionStart', 'SessionEnd']) {
    const t = waiting();
    t.note('bob', event, undefined);
    assert.equal(t.isOpen('bob'), false, event);
  }
  const closed = waiting();
  forgetExitedTerminals(closed, [{ id: 'bob', ptyId: 'pty-bob' }], { listed: true, liveIds: new Set() });
  assert.equal(closed.isOpen('bob'), false, 'the process exited');
});

test('other activity does not clear it, and one answer does not clear two prompts', () => {
  const t = waiting();
  for (const event of ['PreToolUse', 'PostToolUse', 'SubagentStop', 'Notification', undefined]) t.note('bob', event, 'read_file');
  assert.equal(t.isOpen('bob'), true);
  t.note('bob', 'Stop', undefined);
  assert.equal(t.isOpen('bob'), true, "a sub agent's prompt outlives its parent's turn");
  t.note('bob', 'SessionStart', undefined, 'compact');
  assert.equal(t.isOpen('bob'), true, 'a compaction is the same process');

  t.note('bob', 'PermissionRequest', 'read_file');
  t.note('bob', 'PermissionResolved', 'read_file');
  assert.equal(t.isOpen('bob'), true, 'one of two is still up');
  t.note('bob', 'PermissionResolved', 'write_file');
  assert.equal(t.isOpen('bob'), false);
});

test('a question and an approval are held apart, and other agents are not held', () => {
  const t = waiting();
  t.note('bob', 'PreToolUse', 'AskUserQuestion');
  t.note('bob', 'PermissionResolved', 'write_file');
  assert.equal(t.needsApproval('bob'), false);
  assert.equal(t.isOpen('bob'), true, 'the question is still up');
  assert.equal(t.isOpen('pam'), false);
});

test('an agent with a menu up says which one', () => {
  const t = waiting();
  t.note('bob', 'PreToolUse', 'AskUserQuestion');
  assert.deepEqual(menuStatus(t, 'bob', false), { status: 'blocked', action: 'needs your approval', carrying: undefined });
  t.note('bob', 'PermissionResolved', 'write_file');
  assert.deepEqual(menuStatus(t, 'bob', false), { status: 'waiting', action: 'asking a question', carrying: undefined });
  assert.equal(menuStatus(t, 'bob', true).status, 'blocked');
  assert.equal(menuStatus(t, 'pam', false), null);
});

test('an answer with no request leaves nothing behind', () => {
  const t = new OpenQuestionTracker();
  t.note('bob', 'PermissionResolved', 'write_file');
  t.note('bob', 'PermissionRequest', 'write_file');
  assert.equal(t.isOpen('bob'), true);
});

test('a screen is told when the hold starts and ends', () => {
  const t = new OpenQuestionTracker();
  let told = 0;
  t.subscribe(() => { told += 1; });
  t.note('bob', 'PermissionRequest', 'a');
  t.note('bob', 'PermissionRequest', 'b');
  t.forget('bob');
  t.forget('bob');
  assert.equal(told, 2);
});

test('the main process holds its typing and its Enter for as long as the prompt is up', () => {
  const wake = new WorkerWakeWatchdog();
  const at = 1_000_000;
  wake.noteHook('bob', 'PermissionRequest', undefined, at, 'write_file');
  assert.equal(wake.holdsInput('bob', at + 3 * HOUR), true, 'no time limit');
  assert.equal(wake.waitsOnPerson('bob'), true);
  wake.noteHook('bob', 'PermissionResolved', undefined, at + 3 * HOUR, 'write_file');
  assert.equal(wake.holdsInput('bob', at + 3 * HOUR), false);
});

for (const over of ['PermissionResolved', 'SessionEnd']) test(`after ${over}, the earlier "needs your permission" notification holds nothing`, () => {
  const at = 1_000_000;
  const wake = new WorkerWakeWatchdog();
  const proof = new HookProofRecord(() => at);
  wake.noteHook('bob', 'PermissionRequest', undefined, at, 'write_file');
  wake.noteHook('bob', 'Notification', 'Bob needs your permission', at + 6000, undefined, 'permission_prompt');
  proof.note('bob', 'Notification', undefined, { message: 'Bob needs your permission', notificationType: 'permission_prompt' });
  assert.equal(proof.askOpen('bob'), true);
  wake.noteHook('bob', over, undefined, at + 9000);
  proof.note('bob', over);
  assert.equal(wake.holdsInput('bob', at + 9001), false);
  assert.equal(proof.askOpen('bob'), false);
});
