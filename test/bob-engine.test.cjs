'use strict';

// What IBM Bob 2.2.0 needs beyond its entry in the engine list.

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const {
  compactionCommandForProvider, inputBoxEmpty, inputBoxText, promptOnScreen, submitEncodingFor, submitStillPending, submitTextEndsBox, takesContextPrefix, typeAndSubmit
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
    'turn running': [screenWith(HINT, ['  Searching for the files.', '', '⠹ Processing… (Enter to steer, Tab to queue)', '']), false],
    waiting: [screenWith('/compact '), true],
    'waiting, menu open': [screenWith('/compact ', MENU), true],
    'waiting, menu closed': [screenWith('/compact  [Optional instructions for what to preserve]'), true]
  };
  for (const [name, [screen, waiting]] of Object.entries(states)) {
    assert.equal(submitStillPending(screen, '/compact'), waiting, name);
    assert.equal(inputBoxEmpty(inputBoxText(screen), 'bob'), !waiting, `${name}: empty`);
    assert.equal(promptOnScreen(screen), false, `${name}: no approval prompt`);
  }
  for (const hint of ['  Build Anything, @ for context, / for comm…', "  Créez n'importe quoi, @ pour le contexte, / pour les commandes"]) {
    assert.equal(inputBoxEmpty(inputBoxText(screenWith(hint)), 'bob'), true, hint);
    assert.equal(inputBoxEmpty(inputBoxText(screenWith(hint)), 'claude'), false, 'other engines read their box as before');
  }
  assert.equal(submitEncodingFor('bob', '  /clear').payload, '/clear ', 'typed text never looks like the hint');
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

/** Main's submitter in front of the fake Bob. `screen` replaces what Bob shows. */
function office(bob) {
  const { PtySubmitter } = loadTs('src/main/ptySubmit.ts');
  const { HookProofRecord } = loadTs('src/main/hookProof.ts');
  const writes = [];
  const sub = new PtySubmitter({
    write: (_id, data) => { writes.push(data); void bob.io.write(data); bob.onWrite?.(data); return { ok: true }; },
    info: () => ({ pid: 42, cols: 130, rows: 30, hasOutput: true, startedAt: 0 }),
    probe: async () => ({ lines: bob.screen === undefined ? await bob.io.screen() : bob.screen, safe: true, pooled: true }),
    proof: new HookProofRecord(bob.io.now),
    claudeVersion: async () => null,
    log: () => {},
    now: bob.io.now,
    sleep: bob.io.sleep
  });
  return { writes, send: (text) => sub.submit({ ptyId: 'p1', agentId: 'b1', provider: 'bob', source: 'queue', text }) };
}
const RUNNING = ['  Searching.', '', '⠹ Traitement… (Entrée pour orienter, Tab pour mettre en file)', ''];
const GERMAN_APPROVAL = [RULE, '  npm test', '→ Einmalig genehmigen', '  Ablehnen', 'Enter drücken zum Bestätigen', RULE];

test('nothing is typed while Bob shows anything but its message box', async () => {
  const screens = {
    'approval, in English': APPROVAL,
    'approval, in German': GERMAN_APPROVAL,
    'a picker': ['  Select a mode', '❯ Agent', '  Plan', RULE],
    'Vim in NORMAL mode': ['• ok', 'Modo Vim: -- NORMAL --', RULE, `❯ ${HINT}`, RULE],
    'shell mode': ['• ok', RULE, '!   Build Anything, @ for context', RULE],
    'a screen that cannot be read': null
  };
  for (const [name, screen] of Object.entries(screens)) {
    const o = office(Object.assign(fakeBob(), { screen }));
    assert.equal((await o.send('a plain message')).outcome, 'held', name);
    assert.deepEqual(o.writes, [], name);
  }
});

test('Enter is not pressed when an approval opens after the text was typed', async () => {
  const bob = fakeBob();
  bob.onWrite = () => { bob.screen = GERMAN_APPROVAL; };
  const o = office(bob);
  const res = await o.send('a plain message');
  assert.notEqual(res.outcome, 'submitted');
  assert.equal(o.writes.includes('\r'), false);
});

test('a command waits for the end of the turn, a message steers it', async () => {
  const running = Object.assign(fakeBob(), { screen: screenWith(HINT, RUNNING) });
  for (const command of ['/compact', '/clear']) {
    const o = office(running);
    assert.equal((await o.send(command)).outcome, 'held', command);
    assert.deepEqual(o.writes, [], command);
  }
  const { bobScreenTakes } = loadTs('src/shared/providerAutomation.ts');
  assert.equal(bobScreenTakes(screenWith(HINT, RUNNING), 'a plain message', 'type'), true);
  assert.equal(bobScreenTakes(screenWith(HINT, ['⠋ Compacting Context…', '']), '/clear', 'type'), false);
  assert.equal(bobScreenTakes(screenWith(HINT, [...RUNNING, '  1. a queued message', '  2. another', '']), '/clear', 'type'), false);
  const old = ['  ⠹ Installing dependencies…', '', ' Done · 1s', ''];
  assert.equal(bobScreenTakes(screenWith(HINT, old), '/clear', 'type'), true, 'a spinner in old output');
  assert.equal(bobScreenTakes(['Vim Mode: -- INSERT --', ...screenWith(HINT, [])], '/clear', 'type'), true, 'Vim takes text in INSERT');
  const bob = fakeBob();
  const o = office(bob);
  assert.equal((await o.send('/compact')).outcome, 'submitted');
  assert.equal((await o.send('a plain message')).outcome, 'submitted');
  assert.deepEqual(bob.sent, ['/compact', 'a plain message']);
});

test("the first message waits for Bob's box to be drawn", async () => {
  const bob = Object.assign(fakeBob(), { screen: ['', ''] });
  let naps = 0;
  const { sleep } = bob.io;
  bob.io.sleep = async (ms) => { if (++naps === 3) bob.screen = undefined; return sleep(ms); };
  assert.equal((await office(bob).send('a plain message')).outcome, 'submitted');
  assert.deepEqual(bob.sent, ['a plain message']);
});

test('a compact that was asked for goes again when Bob has no token count', () => {
  const { decideContextTrigger } = loadTs('src/shared/contextTriggerDecide.ts');
  const decide = (asked, contextTokens, last) => decideContextTrigger({
    action: 'compact', asked, rule: { enabled: true, message: '' },
    agents: [{ id: 'b1', ptyId: 'p1', status: 'idle', command: 'bob', provider: 'bob', contextTokens }],
    quietMs: () => 60_000, quiesceMs: 30_000, questionOpen: () => false, queued: () => [], lastCompactUsed: { b1: last }
  }).length;
  assert.equal(decide(true, undefined, 0), 1);
  assert.equal(decide(false, undefined, 0), 0, 'the timer does not repeat it');
  assert.equal(decide(true, 90_000, 90_000), 0, 'a count that did not move still stops it');
});

test('a command to Bob goes without context in front, a message with it', () => {
  assert.equal(takesContextPrefix('bob', '/compact keep the plan'), false);
  assert.equal(takesContextPrefix('bob', '/compact keep\nthe plan'), false, 'instructions on two lines');
  assert.equal(submitEncodingFor('bob', '/compact keep\nthe plan').payload, '/compact keep the plan');
  assert.equal(takesContextPrefix('bob', '/my-command'), false, "a project's command");
  assert.equal(takesContextPrefix('bob', '/docs/index.md is outdated'), true, 'a path that starts like a command');
  assert.equal(takesContextPrefix('bob', '/clear\nNow do the next task'), true, 'a task under a command is not lost');
  assert.match(submitEncodingFor('bob', '/clear\nNow do the next task').payload, /\/clear\nNow/);
  assert.equal(takesContextPrefix('bob', '/tmp is full, free some space'), true, 'a path is a message');
  assert.equal(takesContextPrefix('bob', 'a plain message'), true);
  assert.equal(takesContextPrefix('cursor', '/help'), true, 'other engines as before');
  assert.equal(takesContextPrefix('custom', 'ls'), false);
});

test('the orchestrator cannot clear Bob while the hand off before it would stop on an approval', () => {
  const { switchClearCommand } = loadTs('src/shared/providerAutomation.ts');
  assert.equal(switchClearCommand('bob'), null);
  assert.equal(switchClearCommand('claude'), '/clear');
  assert.equal(switchClearCommand('codex'), '/clear');
});
