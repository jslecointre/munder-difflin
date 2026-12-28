'use strict';

// What IBM Bob 2.2.0 needs beyond its entry in the engine list.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const { promptOnScreen } = loadTs('src/shared/providerAutomation.ts');
const { buildWorkerLaunch } = loadTs('src/main/workerLaunch.ts');
const { sessionIdFits } = loadTs('src/shared/resumeStore.ts');
const { recordedSessionFor } = loadTs('src/shared/resumeKey.ts');
const { isResumeRefusalTail } = loadTs('src/shared/resumeRetry.ts');

const RULE = ` ${'─'.repeat(126)}`;
/** Recorded from Bob 2.2.0, with the path shortened. */
const APPROVAL = [
  '  Step 1 failed. Next is step 2, the file-tool read.', '', '',
  RULE, ' Read File /office/hive/agents/bob-1/inbox/m1.json', RULE, '',
  ' ⚠ This operation affects files outside the workspace',
  ' → Approve Once', '   Approve read tools for task', '   Reject', '   Block Outside Workspace', '',
  '   ↑↓ (1/4)', '', ' Wait for input after execution: No (Tab to toggle)', '',
  ' Press Enter to confirm', '', RULE
];

test('the approval dialog is seen although Bob draws a rule under it', () => {
  assert.equal(promptOnScreen(APPROVAL), true);
  const moved = APPROVAL.map((l) => l.replace(' → Approve Once', '   Approve Once').replace('   Reject', ' → Reject'));
  assert.equal(promptOnScreen(moved), true, 'another choice is highlighted');
  assert.equal(promptOnScreen([...APPROVAL, '', '  ~/project  1.95 Bobcoins']), true, 'a status row below');
});

test('an answered or quoted dialog, or prose about one, is no prompt', () => {
  assert.equal(promptOnScreen([...APPROVAL, '• Done.', RULE, ' > ', RULE]), false);
  assert.equal(promptOnScreen([...APPROVAL, '• Done, the file is read.', '  Next step.']), false, 'a reply, no input box yet');
  assert.equal(promptOnScreen([...APPROVAL, RULE, ' > ', RULE, '  ? for shortcuts']), false, 'quoted above an input box');
  assert.equal(promptOnScreen(['I chose Approve Once and pressed Enter to confirm.', RULE, ' > ', RULE]), false);
});

test('a temp on Bob gets no --model, which Bob would refuse; other engines keep theirs', () => {
  const args = (requestProvider) => buildWorkerLaunch({ requestProvider, requestModel: 'some-model', autoMode: false }).args;
  assert.deepEqual(args('bob'), []);
  for (const provider of ['claude', 'codex', 'copilot']) assert.deepEqual(args(provider), ['--model', 'some-model'], provider);
  const custom = buildWorkerLaunch({ requestCommand: 'my-agent', requestModel: 'some-model', autoMode: false });
  assert.deepEqual(custom.args, ['--model', 'some-model']);
});

test("only Bob's own session ids are handed to --resume", () => {
  assert.equal(sessionIdFits('bob', '68e0e89d6977ecf7c4676eb2cd7a111e'), true);
  assert.equal(sessionIdFits('bob', '1b4e28ba-2fa1-41d2-883f-0016d3cca427'), false, "Claude's form");
  assert.equal(sessionIdFits('bob', 'ses_abc'), false);
});

test('after a change of engine and back, the newest session of the engine itself is continued', () => {
  const bob = '68e0e89d6977ecf7c4676eb2cd7a111e';
  const claude = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
  const fits = (s) => sessionIdFits('bob', s);
  assert.equal(recordedSessionFor({ sessionId: claude, sessionHistory: [bob] }, fits), bob);
  assert.equal(recordedSessionFor({ sessionId: claude, sessionHistory: [bob], refusedSessions: [bob] }, fits), undefined);
  assert.equal(recordedSessionFor({ sessionId: claude }, fits), undefined);
  assert.equal(recordedSessionFor(undefined, fits), undefined);
});

test('a session Bob refuses to open is recognised, so the agent starts fresh', () => {
  assert.equal(isResumeRefusalTail('Error: No task found with id 68e0e89d6977ecf7c4676eb2cd7a111e'), true);
});
