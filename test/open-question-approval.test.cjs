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

for (const readable of [true, false]) test(`a prompt that opens while the screen is read gets no Enter (${readable ? 'readable' : 'unreadable'} screen)`, async () => {
  const { PtySubmitter } = loadTs('src/main/ptySubmit.ts');
  const wake = new WorkerWakeWatchdog();
  const writes = [];
  let t = 1_000_000;
  const now = () => t;
  const submitter = new PtySubmitter({
    write: (_id, data) => { writes.push(data); return { ok: true }; },
    info: () => ({ pid: 42, cols: 100, rows: 30, hasOutput: true, startedAt: 0 }),
    probe: async () => {
      // The text is in the box, and the request arrives before the screen shows the prompt.
      if (writes.length) wake.noteHook('bob', 'PermissionRequest', undefined, t, 'write_file');
      return { lines: readable ? ['─'.repeat(80), '> do the next task', '─'.repeat(80)] : null, safe: true, pooled: true };
    },
    inputHeld: (id) => wake.holdsInput(id, t),
    proof: new HookProofRecord(now),
    claudeVersion: async () => null,
    log: () => {},
    now,
    sleep: async (ms) => { t += ms; }
  });
  await submitter.submit({ ptyId: 'p1', agentId: 'bob', provider: 'custom', source: 'queue', text: 'do the next task' });
  assert.ok(writes.join('').includes('do the next task'));
  assert.equal(writes.some((w) => w.endsWith('\r')), false);
});

test("a sub agent's events do not end another approval prompt", () => {
  const t = new OpenQuestionTracker();
  const note = (name, id, source) => t.note('jim', name, 'write_file', source, id);
  note('PermissionRequest', 'a');
  note('PermissionRequest', 'b');
  note('UserPromptSubmit'); // a sub agent starts, under the same agent and session id
  note('PermissionResolved', 'b');
  note('PermissionResolved', 'b');
  note('PostToolUse', 'c');
  assert.equal(t.needsApproval('jim'), true);
  note('PostToolUse', 'a');
  assert.equal(t.needsApproval('jim'), false, 'the tool ran, so its prompt was answered');
  note('PermissionRequest', 'd');
  note('SessionStart', undefined, 'clear');
  assert.equal(t.needsApproval('jim'), false);
});

test("Bob's own question holds the input until it is answered", () => {
  const t = new OpenQuestionTracker();
  t.note('jim', 'PreToolUse', 'ask_followup_question');
  assert.equal(t.isOpen('jim'), true);
  t.note('jim', 'UserPromptSubmit'); // a sub agent starts beside it
  assert.equal(t.isOpen('jim'), true);
  t.note('jim', 'PostToolUse', 'ask_followup_question');
  assert.equal(t.isOpen('jim'), false);
});

test('a reloaded window takes the open prompts from the app', () => {
  const main = new OpenQuestionTracker();
  main.note('jim', 'PermissionRequest', 'write_file', undefined, 'a');
  main.note('pam', 'PreToolUse', 'ask_followup_question');
  const fresh = new OpenQuestionTracker();
  let told = 0;
  fresh.subscribe(() => { told++; });
  fresh.note('old', 'PermissionRequest', 'x');
  told = 0;
  fresh.restore(JSON.parse(JSON.stringify(main.snapshot())));
  assert.deepEqual(['jim', 'pam', 'old'].map((id) => [fresh.needsApproval(id), fresh.isOpen(id)]), [[true, true], [false, true], [false, false]]);
  assert.equal(told, 1);
});

test('an approval whose end was never reported is cleared by the prompt after the turn', () => {
  const t = new OpenQuestionTracker();
  t.note('jim', 'PermissionRequest', 'write_file', undefined, 'a');
  t.note('jim', 'PermissionRequest', 'write_file', undefined, 'a');
  t.note('jim', 'Stop');
  assert.equal(t.needsApproval('jim'), true, "a background sub agent's prompt outlives the turn");
  t.note('jim', 'UserPromptSubmit');
  assert.equal(t.needsApproval('jim'), false);
  t.note('jim', 'PermissionRequest', 'write_file', undefined, 'b');
  t.note('jim', 'PermissionRequest', 'write_file', undefined, 'b');
  t.note('jim', 'PermissionResolved', 'write_file', undefined, 'b');
  assert.equal(t.needsApproval('jim'), false, 'reported twice, answered once');
});

test('an agent whose hooks are gone no longer waits on the person, as far as the app knows', () => {
  const wake = new WorkerWakeWatchdog();
  wake.noteHook('bob', 'PermissionRequest', undefined, 1_000_000, 'write_file');
  wake.noteHook('bob', 'Notification', 'Bob needs your approval', 1_000_001);
  wake.forgetMenu('bob');
  assert.deepEqual([wake.waitsOnPerson('bob'), wake.holdsInput('bob', 1_000_002)], [false, false]);
});
