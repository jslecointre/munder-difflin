'use strict';

// The hive tools server, spoken to as an engine does: a process of its own, one
// JSON-RPC message per line.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { HiveGrants } = loadTs('src/main/hiveGrants.ts');
const SERVER = path.join(__dirname, '..', 'resources', 'hive-mcp.cjs');

function connect(t, grantsDir, nodeArgs = []) {
  const child = spawn(process.execPath, [...nodeArgs, SERVER, grantsDir], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  const waiting = new Map();
  let id = 0;
  require('node:readline').createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  const raw = (line, replyId) => new Promise((done) => { waiting.set(replyId, done); child.stdin.write(`${line}\n`); });
  const request = (method, params) => { id += 1; return raw(JSON.stringify({ jsonrpc: '2.0', id, method, params }), id); };
  const call = async (token, name, args = {}) => {
    const { result } = await request('tools/call', { name, arguments: { ...args, ...(token === undefined ? {} : { _token: token }) } });
    return { text: result.content[0].text, refused: result.isError === true };
  };
  return { raw, request, call, child };
}

async function office(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md hive tools '));
  t.after(() => removeHive(home));
  const hive = new HiveManager(() => home);
  await hive.ensureAgent({ id: 'god', name: 'Michael', provider: 'claude', cwd: home, isGod: true });
  await hive.ensureAgent({ id: 'bob-1', name: 'Bob', provider: 'claude', cwd: home });
  await hive.ensureAgent({ id: 'pam-1', name: 'Pam', provider: 'claude', cwd: home });
  const grants = new HiveGrants(path.join(home, 'the grants'));
  const root = path.join(home, 'hive');
  return { home, hive, root, grants, dir: (id, ...p) => path.join(root, 'agents', id, ...p), ...connect(t, grants.dir) };
}

test('it speaks the protocol', async (t) => {
  const { request, raw, child } = connect(t, os.tmpdir());
  const init = await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal((await request('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-06-18');
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const { tools } = (await request('tools/list')).result;
  assert.deepEqual(tools.map((x) => x.name), ['list_files', 'read_file', 'write_file', 'append_file', 'edit_file', 'move_file']);
  assert.doesNotMatch(JSON.stringify(tools), /token/i, 'the model is not told about the token');
  assert.equal((await raw('{not json', null)).error.code, -32700);
  assert.equal((await request('nope')).error.code, -32601);
  assert.equal((await request('tools/call', { name: 'constructor' })).error.code, -32602);
});

test('an agent lists, reads, writes, appends and moves its own files', async (t) => {
  const { grants, root, dir, call } = await office(t);
  const token = grants.issue(root, 'bob-1');
  fs.writeFileSync(dir('bob-1', 'inbox', 'm1.json'), '{"body":"héllo"}');

  assert.match((await call(token, 'list_files')).text, /^inbox\/$/m);
  assert.match((await call(token, 'list_files', { path: 'inbox' })).text, /^inbox\/m1\.json \(\d+ bytes\)$/m);
  assert.match((await call(token, 'list_files', { path: 'inbox' })).text, /^inbox\/\.done\/$/m);
  assert.equal((await call(token, 'read_file', { path: 'inbox/m1.json' })).text, '{"body":"héllo"}');
  assert.equal((await call(token, 'read_file', { path: dir('bob-1', 'inbox', 'm1.json') })).text, '{"body":"héllo"}', 'the full path of the protocol');

  assert.equal((await call(token, 'write_file', { path: 'memory.md', content: 'one\n' })).refused, false);
  await call(token, 'append_file', { path: 'memory.md', content: 'two\n' });
  assert.equal(fs.readFileSync(dir('bob-1', 'memory.md'), 'utf8'), 'one\ntwo\n');
  await call(token, 'write_file', { path: 'spawn-requests/job.json', content: '{}' });
  assert.equal(fs.readFileSync(dir('bob-1', 'spawn-requests', 'job.json'), 'utf8'), '{}');

  assert.equal((await call(token, 'move_file', { from: 'inbox/m1.json', to: 'inbox/.done' })).refused, false);
  assert.equal(fs.existsSync(dir('bob-1', 'inbox', '.done', 'm1.json')), true);
  assert.equal((await call(token, 'move_file', { from: 'memory.md', to: 'handoff.md' })).refused, true, 'nothing is overwritten');

  assert.equal((await call(token, 'read_file', { path: path.join(root, 'PROTOCOL.md') })).refused, false, 'a shared file');
  fs.mkdirSync(path.join(root, 'connections'), { recursive: true });
  fs.writeFileSync(path.join(root, 'connections', 'README.md'), 'how to ask');
  assert.equal((await call(token, 'read_file', { path: path.join(root, 'connections', 'README.md') })).text, 'how to ask');
  assert.equal((await call(token, 'read_file', { path: 'nope.md' })).text, 'There is no such file.');
});

test('what the app picks up is never lost, half written or in place of a folder', async (t) => {
  const { grants, root, dir, call } = await office(t);
  const token = grants.issue(root, 'bob-1');
  for (const folder of ['outbox', 'spawn-requests', 'connections/requests']) {
    const file = `${folder}/m.json`;
    assert.equal((await call(token, 'write_file', { path: folder, content: 'x' })).refused, true, `${folder} is a folder`);
    assert.equal((await call(token, 'append_file', { path: file, content: '{' })).refused, true, 'never in halves');
    assert.equal((await call(token, 'write_file', { path: file, content: '{"n":1}' })).refused, false);
    assert.equal((await call(token, 'write_file', { path: file, content: '{"n":2}' })).refused, true, 'still waiting');
    assert.equal(fs.readFileSync(dir('bob-1', ...folder.split('/'), 'm.json'), 'utf8'), '{"n":1}');
  }
  for (const p of ['notes/', 'connections/results']) assert.equal((await call(token, 'write_file', { path: p, content: 'x' })).refused, true, p);
  await call(token, 'write_file', { path: 'draft.json', content: '{}' });
  fs.rmSync(dir('bob-1', 'connections'), { recursive: true });
  assert.equal((await call(token, 'move_file', { from: 'draft.json', to: 'connections/requests' })).refused, false);
  assert.equal(fs.existsSync(dir('bob-1', 'connections', 'requests', 'draft.json')), true);
  await call(token, 'move_file', { from: 'connections/requests/draft.json', to: 'notes/' });
  assert.equal(fs.existsSync(dir('bob-1', 'notes', 'draft.json')), true);
});

test('its skills can be read, not changed, and any text gets an answer', async (t) => {
  const { grants, root, dir, call } = await office(t);
  const token = grants.issue(root, 'bob-1');
  fs.mkdirSync(dir('bob-1', '.claude', 'skills', 'capabilities'), { recursive: true });
  fs.writeFileSync(dir('bob-1', '.claude', 'skills', 'capabilities', 'SKILL.md'), 'skills');
  const skill = '.claude/skills/capabilities/SKILL.md';
  assert.equal((await call(token, 'read_file', { path: skill })).text, 'skills');
  assert.equal((await call(token, 'write_file', { path: skill, content: 'x' })).refused, true);
  const text = 'a\u2028b\u2029c\r\nd';
  await call(token, 'write_file', { path: 'notes.md', content: text });
  assert.equal(fs.readFileSync(dir('bob-1', 'notes.md'), 'utf8'), text);
});

test('a long file is read in parts', async (t) => {
  const { grants, root, dir, call } = await office(t);
  const token = grants.issue(root, 'bob-1');
  fs.writeFileSync(dir('bob-1', 'memory.md'), 'x'.repeat(100_000) + 'the end');
  assert.match((await call(token, 'read_file', { path: 'memory.md' })).text, /7 more characters: read on with offset 100000/);
  assert.equal((await call(token, 'read_file', { path: 'memory.md', offset: 100_000 })).text, 'the end');
});

test('a call without a valid token opens nothing', async (t) => {
  const { home, grants, root, dir, call } = await office(t);
  const read = (token) => call(token, 'read_file', { path: 'memory.md' });
  const token = grants.issue(root, 'bob-1');
  for (const bad of [undefined, '', 42, 'x'.repeat(43), '../../hive/registry', token.slice(0, -1)]) {
    assert.equal((await read(bad)).refused, true, String(bad));
  }

  fs.writeFileSync(dir('pam-1', 'memory.md'), "Pam's");
  fs.writeFileSync(dir('bob-1', 'memory.md'), "Bob's");
  assert.equal((await read(grants.issue(root, 'pam-1'))).text, "Pam's", 'each token opens its own folder');
  assert.equal((await read(token)).text, "Bob's");

  const next = grants.issue(root, 'bob-1');
  assert.equal((await read(token)).refused, true, 'the start before');
  grants.revoke(token);
  assert.equal((await read(next)).text, "Bob's", 'the old terminal closing late ends only its own token');
  grants.revoke(next);
  assert.equal((await read(next)).refused, true, 'the agent stopped');

  const { pid } = spawnSync(process.execPath, ['-e', '']);
  const crashed = new HiveGrants(grants.dir, pid).issue(root, 'bob-1');
  assert.equal((await read(crashed)).refused, true, 'the app that issued it is gone');
  const before = fs.readdirSync(grants.dir).length;
  grants.issue(root, 'bob-1');
  assert.equal(fs.readdirSync(grants.dir).length, before, 'and what it left is removed');

  const onDisk = fs.readdirSync(grants.dir).map((f) => f + fs.readFileSync(path.join(grants.dir, f), 'utf8')).join();
  assert.equal(onDisk.includes(token) || onDisk.includes(next), false);
  assert.equal(path.relative(root, grants.dir).startsWith('..') && grants.dir.startsWith(home), true);
});

test('there is no way out of the folder, and the files of the app stay its own', async (t) => {
  const { home, grants, root, dir, call } = await office(t);
  const token = grants.issue(root, 'bob-1');
  const outside = path.join(home, 'secret.txt');
  fs.writeFileSync(outside, 'secret');
  fs.writeFileSync(dir('bob-1', '.broker'), 'key');
  fs.writeFileSync(dir('bob-1', 'settings.json'), 'key');
  const paths = ['../pam-1/memory.md', 'inbox/../../pam-1/memory.md', dir('pam-1', 'memory.md'), outside, `${dir('bob-1')}-2/x`, '.broker', 'settings.json', '.claude/settings.json', '\0'];
  // Windows allows links only to an administrator or in developer mode; a junction always works.
  fs.symlinkSync(home, dir('bob-1', 'way-out'), 'junction');
  fs.symlinkSync(path.join(home, 'not-there'), dir('bob-1', 'nowhere'), 'junction');
  paths.push('way-out/secret.txt', 'way-out/new.txt', 'nowhere', 'nowhere/x');
  if (process.platform !== 'win32') {
    fs.symlinkSync(outside, dir('bob-1', 'link.txt'));
    paths.push('link.txt');
  } else {
    paths.push('\\\\host\\share\\x', 'D:\\x', 'memory.md:stream');
  }
  const has = fs.existsSync(dir('pam-1', 'memory.md')) && fs.readFileSync(dir('pam-1', 'memory.md'), 'utf8');
  for (const p of paths) {
    const got = await call(token, 'read_file', { path: p });
    assert.equal(got.refused, true, `read ${p}`);
    assert.doesNotMatch(got.text, /secret$|^key/);
    for (const [tool, args] of [['write_file', { path: p, content: 'x' }], ['append_file', { path: p, content: 'x' }], ['move_file', { from: 'memory.md', to: p }], ['move_file', { from: p, to: 'taken.txt' }]]) {
      assert.equal((await call(token, tool, args)).refused, true, `${tool} ${JSON.stringify(args)}`);
    }
  }
  assert.equal(fs.readFileSync(outside, 'utf8'), 'secret');
  assert.equal(fs.readFileSync(dir('pam-1', 'memory.md'), 'utf8'), has);
  assert.equal(fs.existsSync(path.join(home, 'new.txt')) || fs.existsSync(path.join(home, 'not-there')), false);

  for (const p of ['identity.md', 'cursor.json', path.join(root, 'PROTOCOL.md'), path.join(root, 'board.md'), '.']) {
    assert.equal((await call(token, 'write_file', { path: p, content: 'x' })).refused, true, `write ${p}`);
  }
  const listed = (await call(token, 'list_files')).text;
  assert.doesNotMatch(listed, /broker|settings|way-out|nowhere|link\.txt/);
  assert.equal((await call(token, 'list_files', { path: '..' })).refused, true);
});

test('a piece of a file is replaced, when it is there exactly once', async (t) => {
  const { grants, root, dir, call } = await office(t);
  const token = grants.issue(root, 'bob-1');
  const edit = (path_, old_text, new_text) => call(token, 'edit_file', { path: path_, old_text, new_text });
  const now = () => fs.readFileSync(dir('bob-1', 'handoff.md'), 'utf8');
  fs.writeFileSync(dir('bob-1', 'handoff.md'), 'State: open\nNext: count\nNext: sort\n');
  assert.equal((await edit('handoff.md', 'open', "$& costs $1, $' too")).refused, false);
  assert.equal(now(), "State: $& costs $1, $' too\nNext: count\nNext: sort\n", 'taken as it is');
  assert.match((await edit('handoff.md', 'Next: ', '')).text, /more than once/);
  assert.match((await edit('handoff.md', 'gone', 'x')).text, /not in the file as it is now/);
  for (const bad of ['', undefined]) assert.equal((await edit('handoff.md', bad, 'x')).refused, true);
  assert.equal((await edit('handoff.md', 'count', undefined)).refused, true);
  assert.equal((await edit('handoff.md', '\nNext: sort', '')).refused, false);
  assert.equal(now(), "State: $& costs $1, $' too\nNext: count\n");
  fs.writeFileSync(dir('bob-1', 'outbox', 'm.json'), '{"n":1}');
  for (const p of ['outbox/m.json', 'identity.md', path.join(root, 'board.md'), path.join(root, 'tasks.json'), dir('pam-1', 'memory.md')]) {
    assert.equal((await edit(p, 'e', 'x')).refused, true, p);
  }
  assert.equal((await edit('nope.md', 'a', 'b')).text, 'There is no such file.');
});

test('the orchestrator changes the plan, the cards and new requests, and nothing more', async (t) => {
  const { grants, root, dir, call } = await office(t);
  const god = grants.issue(root, 'god', true);
  const bob = grants.issue(root, 'bob-1');
  const at = (...p) => path.join(root, ...p);
  const write = (token, p, content = '{}') => call(token, 'write_file', { path: p, content });
  fs.writeFileSync(at('board.md'), 'old');
  fs.writeFileSync(dir('bob-1', 'memory.md'), "Bob's");
  fs.writeFileSync(dir('bob-1', '.broker'), 'key');
  fs.writeFileSync(dir('bob-1', 'settings.json'), 'key');
  fs.mkdirSync(at('projects', 'paper'), { recursive: true });

  const queues = ['spawn-requests', 'compact-requests', 'clear-requests', 'archive-requests'];
  for (const p of ['board.md', ...queues.map((q) => `${q}/one.json`)]) {
    assert.equal((await write(bob, at(p))).refused, true, `an agent: ${p}`);
    assert.equal((await write(god, at(p))).refused, false, p);
    assert.equal(fs.readFileSync(at(p), 'utf8'), '{}');
  }
  assert.equal((await call(god, 'append_file', { path: at('board.md'), content: ' more' })).refused, false);
  for (const q of queues) {
    assert.equal((await write(god, at(q, 'one.json'), 'x')).refused, true, 'still waiting');
    for (const p of [at(q), at(q, 'two.txt'), at(q, '.two.json'), at(q, '.done', 'two.json')]) assert.equal((await write(god, p)).refused, true, p);
    assert.match((await call(god, 'list_files', { path: at(q) })).text, /one\.json/);
    assert.equal((await call(bob, 'list_files', { path: at(q) })).refused, true);
  }

  // Named without a folder, as the protocol does: never his own folder, where the app doesn't look.
  assert.equal((await write(god, 'spawn-requests/two.json')).refused, false);
  assert.equal(fs.existsSync(at('spawn-requests', 'two.json')), true);
  assert.equal((await write(god, './board.md', 'plan')).refused, false);
  assert.equal(fs.readFileSync(at('board.md'), 'utf8'), 'plan');
  assert.equal((await write(bob, 'board.md', 'mine')).refused, false);
  assert.equal(fs.readFileSync(dir('bob-1', 'board.md'), 'utf8'), 'mine');

  fs.writeFileSync(at('board-archive.md'), 'old plan');
  assert.equal((await call(god, 'read_file', { path: at('board-archive.md') })).text, 'old plan');
  assert.equal((await write(god, at('board-archive.md'))).refused, true);
  assert.equal((await call(bob, 'read_file', { path: at('board-archive.md') })).refused, true);

  assert.equal((await call(god, 'read_file', { path: dir('bob-1', 'memory.md') })).text, "Bob's");
  assert.match((await call(god, 'list_files', { path: at('agents') })).text, /bob-1\/$/m);
  assert.doesNotMatch((await call(god, 'list_files', { path: dir('bob-1') })).text, /broker|settings/);
  for (const p of [dir('bob-1', '.broker'), dir('bob-1', 'settings.json'), at('.git', 'config'), at('hooks.sock'), at('bin'), root, at('projects', 'paper')]) {
    assert.equal((await call(god, 'read_file', { path: p })).refused, true, `read ${p}`);
    assert.equal((await call(god, 'list_files', { path: p })).refused, true, `list ${p}`);
  }
  for (const p of [dir('bob-1', 'memory.md'), dir('bob-1', 'inbox', 'm.json'), at('registry.json'), at('PROTOCOL.md'), at('log.jsonl'), at('fleet.json'), at('projects', 'paper', 'x.json'), at('new.md'), dir('god', 'identity.md')]) {
    assert.equal((await write(god, p)).refused, true, `write ${p}`);
  }
  for (const [from, to] of [[at('board.md'), 'b.md'], ['memory.md', at('spawn-requests', 'm.json')], [at('spawn-requests', 'one.json'), 'o.json']]) {
    assert.equal((await call(god, 'move_file', { from, to })).refused, true, `move ${from}`);
  }
});

test('a card is changed on the board as it is now, and a broken board is refused', async (t) => {
  const { hive, grants, root, call } = await office(t);
  const god = grants.issue(root, 'god', true);
  const file = path.join(root, 'tasks.json');
  const edit = (old_text, new_text) => call(god, 'edit_file', { path: file, old_text, new_text });
  const card = (id, title) => ({ id, title, status: 'todo', dependsOn: [], priority: 1, createdAt: '2026-12-29T00:00:00Z' });
  hive.writeTasks([card('a', 'Count the paper')]);
  await call(god, 'read_file', { path: file });
  hive.addTask(card('b', 'From the app')); // after he read it
  assert.equal((await edit('"title": "Count the paper"', '"title": "Count it twice"')).refused, false);
  assert.deepEqual(hive.tasks().tasks.map((c) => c.title), ['Count it twice', 'From the app']);

  const before = fs.readFileSync(file, 'utf8');
  assert.match((await edit('"title": "Count it twice",', '"title": "Count it twice"')).text, /no longer be valid JSON/);
  assert.match((await edit('"tasks":', '"cards":')).text, /list of cards/);
  assert.match((await call(god, 'write_file', { path: file, content: '{"tasks":[]}' })).text, /Use edit_file/);
  assert.equal((await call(god, 'append_file', { path: file, content: ' ' })).refused, true);
  assert.equal(fs.readFileSync(file, 'utf8'), before);

  fs.writeFileSync(file, before.replace(/\}\s*$/, '')); // damaged by something else: he can repair it
  assert.equal((await edit(before.trimEnd().slice(-20, -1), `${before.trimEnd().slice(-20, -1)}}`)).refused, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), JSON.parse(before));
});

test('a board the app writes during an edit is kept', async (t) => {
  const { home, grants, root } = await office(t);
  const file = path.join(root, 'tasks.json');
  // Between the server's read and its rename, the app writes its own version.
  const app = path.join(home, 'app.cjs');
  fs.writeFileSync(app, `const fs = require('node:fs'); const write = fs.writeFileSync;
fs.writeFileSync = (f, ...rest) => { write(f, ...rest); write(${JSON.stringify(file)}, '{"tasks":[{"title":"From the app"}]}'); };`);
  const { call } = connect(t, grants.dir, ['--require', app]);
  const got = await call(grants.issue(root, 'god', true), 'edit_file', { path: file, old_text: '[]', new_text: '[{"title":"His"}]' });
  assert.match(got.text, /changed just now/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"tasks":[{"title":"From the app"}]}');
  assert.deepEqual(fs.readdirSync(root).filter((f) => f.endsWith('.tmp')), []);
});

test('a message written through it is delivered', async (t) => {
  const { hive, grants, root, dir, call } = await office(t);
  const token = grants.issue(root, 'bob-1');
  await call(token, 'write_file', { path: 'outbox/m.json', content: JSON.stringify({ to: 'pam-1', act: 'inform', subject: 'Hello', body: 'From Bob' }) });
  assert.equal(hive.routeOnce(), 1);
  const [file] = fs.readdirSync(dir('pam-1', 'inbox')).filter((f) => f.endsWith('.json'));
  const got = JSON.parse(fs.readFileSync(dir('pam-1', 'inbox', file), 'utf8'));
  assert.deepEqual([got.from, got.subject, got.body], ['bob-1', 'Hello', 'From Bob']);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'log.jsonl'), 'utf8'), new RegExp(token));
});
