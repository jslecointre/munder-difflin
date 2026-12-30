'use strict';

// The step between an installed engine and a running agent: when it may start, and that
// the sign in texts name the button the panel really has.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { loginCommandLine, setupCanGoManual, setupCanStart, setupCanStartAnyway } = loadTs('src/shared/cliSetup.ts');

const state = (provider, over = {}) => ({ phase: 'signin', provider, label: provider, loginCommand: loginCommandLine(`/usr/bin/${provider}`, provider), ...over });
const doors = (s) => [setupCanStart(s), setupCanStartAnyway(s), setupCanGoManual(s)];

test('an engine that signs in on its first run can start as soon as it is installed', () => {
  assert.equal(state('bob').loginCommand, null);
  assert.deepEqual(doors(state('bob')), [true, false, true]);
  assert.deepEqual(doors(state('bob', { phase: 'installing' })), [false, false, false]);
});

test('an engine with its own login starts once signed in, or on purpose after a failed login', () => {
  assert.equal(state('codex').loginCommand, 'codex login');
  assert.deepEqual(doors(state('codex', { login: 'running' })), [false, false, true]);
  assert.deepEqual(doors(state('codex', { login: 'failed' })), [false, true, true]);
  assert.deepEqual(doors(state('codex', { login: 'done' })), [true, false, false]);
  assert.deepEqual(doors(state('codex', { login: 'running', signedIn: true })), [true, false, false]);
  assert.deepEqual(doors(state('codex', { phase: 'manual' })), [true, false, false]);
});

test('in every language, the sign in texts name the start button', () => {
  const dir = path.join(__dirname, '..', 'src', 'renderer', 'src', 'i18n', 'locales');
  for (const file of fs.readdirSync(dir)) {
    const { terminal } = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (!terminal) continue;
    for (const key of ['deviceWhatSetup', 'browserWhatSetup']) {
      assert.ok(terminal.cliLogin[key].includes(terminal.cliSetup.start), `${file} ${key}`);
    }
  }
});
