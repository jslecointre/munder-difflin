'use strict';

// What IBM Bob 2.2.0 needs beyond its entry in the engine list.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  compactionCommandForProvider, inputBoxEmpty, inputBoxText, promptOnScreen, submitEncodingFor, submitStillPending, submitTextEndsBox, typeAndSubmit
} = loadTs('src/shared/providerAutomation.ts');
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

const HINT = '  Build Anything, @ for context, / for commands, $ for skills';
/** Bob 2.2.0's screen with `box` in its input box, as recorded. */
const screenWith = (box, above = ['• ok', '', ' Done · 1s · 0.07 🅞', '']) => [
  ...above, RULE, ...`❯ ${box}`.split('\n'), RULE, ' Agent Mode (auto-approve) · 32.9k / 270.0k (12%) · 0.07 🅞'
];
const MENU = [
  ` ┌${'─'.repeat(126)}┐`, ' │  Available Commands:', ' │', ' │   ❯ /compact - Compact conversation context', ` └${'─'.repeat(126)}┘`
];

test("Bob's input box is read in each state", () => {
  const states = {
    empty: [screenWith(HINT), false],
    'turn running': [screenWith(HINT, ['  Searching for the files.', '', ' ⠹ Processing… (Enter to steer, Tab to queue)', '']), false],
    waiting: [screenWith('/compact '), true],
    'waiting, menu open': [screenWith('/compact ', MENU), true],
    'waiting, menu closed': [screenWith('/compact  [Optional instructions for what to preserve]'), true]
  };
  for (const [name, [screen, waiting]] of Object.entries(states)) {
    assert.equal(submitStillPending(screen, '/compact'), waiting, name);
    assert.equal(inputBoxEmpty(inputBoxText(screen)), !waiting, `${name}: empty`);
    assert.equal(promptOnScreen(screen), false, `${name}: no approval prompt`);
  }
  const paste = screenWith('[Pasted text #1 - 16 lines]\n   ');
  assert.equal(submitStillPending(paste, 'line\n'.repeat(16)), true, 'a long paste is folded');
  assert.equal(submitTextEndsBox(paste, 'line\n'.repeat(16)), true);
  assert.equal(submitStillPending(screenWith('a message that waits'), 'a message that waits'), true);
});

/** Bob's input as 2.2.0 handles it: a menu opens on an unfinished last word, and
 *  Enter then picks its row instead of sending. */
function fakeBob() {
  const bob = { box: '', sent: [], presses: 0 };
  let t = 1_000_000;
  const menuOpen = () => /^\/\S*$|(?:^|\s)[@$]\S*$/.test(bob.box);
  bob.io = {
    write: async (data) => {
      if (data !== '\r') { bob.box += data.replace(/\x1b\[20[01]~/g, ''); return; }
      bob.presses += 1;
      if (menuOpen()) bob.box = bob.box.replace(/\S*$/, (w) => (w === '/compact' ? '/compact ' : 'the-first-row '));
      else { bob.sent.push(bob.box.trim()); bob.box = ''; }
    },
    screen: async () => screenWith(bob.box || HINT, menuOpen() ? MENU : undefined),
    sleep: async (ms) => { t += ms; },
    now: () => t,
    hookChannel: () => false,
    promptSeen: () => false,
    activitySeen: () => false,
    eventSeen: () => false,
    safeToType: async () => true,
    safeToPress: async () => true
  };
  return bob;
}

test('one Enter sends exactly what the app typed, never a row of a menu', async () => {
  const texts = [
    '/compact', '/clear', compactionCommandForProvider('bob'), 'a plain message', 'read @src/app.ts', 'use $review',
    'two lines\nending with @file', 'an address a@b.c', '/tmp/notes'
  ];
  for (const text of texts) {
    const bob = fakeBob();
    const res = await typeAndSubmit(bob.io, { text, encoding: submitEncodingFor('bob', text), idle: true });
    assert.deepEqual([res.outcome, bob.presses, bob.sent], ['submitted', 1, [text]], text);
  }
});

test('only Bob gets the space that closes the menu', () => {
  assert.equal(submitEncodingFor('bob', '/clear').payload, '/clear ');
  assert.equal(submitEncodingFor('bob', 'a plain message').payload, 'a plain message');
  for (const p of ['codex', 'grok', 'gemini', 'kimi', 'opencode', 'copilot', 'custom']) {
    assert.doesNotMatch(submitEncodingFor(p, 'read @file').payload, /@file /, p);
  }
});
