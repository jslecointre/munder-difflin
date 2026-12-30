'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const { readBobUsage, bobDatabase, BobUsageWatcher } = loadTs('src/main/bobUsage.ts');
const { fmtBobcoins, bobUsagePatch } = loadTs('src/shared/bobUsage.ts');
const { EngineUsageFeed } = loadTs('src/main/engineUsageFeed.ts');

let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch { /* Node 20 has none */ }
const skip = DatabaseSync ? false : 'node:sqlite is not in this Node';
const open = (file) => new DatabaseSync(file, { readOnly: true });

/** A made-up database with Bob's `tasks` table, held open as a running Bob holds it. */
function database(t, columns = 'id TEXT PRIMARY KEY, first_message TEXT, costs TEXT') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bob usage-'));
  const file = path.join(dir, 'bob.db');
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE tasks (${columns})`);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { file, db, add: (id, costs) => db.prepare('INSERT OR REPLACE INTO tasks (id, costs) VALUES (?, ?)').run(id, costs) };
}

test('the agent\'s own session is read, as it stands now', { skip }, (t) => {
  const { file, add } = database(t);
  add('mine', '{"cost":0.4231,"contextTokens":42100}');
  add('other', '{"cost":9,"contextTokens":9}');
  assert.deepEqual(readBobUsage('mine', open, file), { bobcoins: 0.4231, contextTokens: 42100 });
  add('mine', '{"cost":1,"contextTokens":50000,"contextWindow":200000}');
  assert.deepEqual(readBobUsage('mine', open, file), { bobcoins: 1, contextTokens: 50000, contextLimit: 200000 });
});

test('no database, no such session and an unknown format are "not known", never 0', { skip }, (t) => {
  const { file, add } = database(t);
  assert.equal(readBobUsage('mine', open, path.join(path.dirname(file), 'none.db')), null);
  assert.equal(fs.existsSync(path.join(path.dirname(file), 'none.db')), false, 'and none is made');
  assert.equal(readBobUsage('mine', open, file), null);
  for (const costs of [null, '', 'null', '[]', '{not json', '{"cost":"1","contextTokens":1}', '{"cost":1}', '{"spend":{"cost":1}}', '{"cost":-1,"contextTokens":1}']) {
    add('mine', costs);
    assert.equal(readBobUsage('mine', open, file), null, String(costs));
  }
  assert.equal(readBobUsage('mine', open, database(t, 'id TEXT, spend TEXT').file), null, 'the column has another name');
  const text = path.join(path.dirname(file), 'text.db');
  fs.writeFileSync(text, 'not a database, whatever its name says');
  assert.equal(readBobUsage('mine', open, text), null);
});

test('a locked database leaves the last answer standing', { skip }, (t) => {
  const { file, db, add } = database(t);
  add('mine', '{"cost":1,"contextTokens":2}');
  db.exec('PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE');
  assert.equal(readBobUsage('mine', open, file), undefined);
  db.exec('COMMIT');
  assert.equal(readBobUsage('mine', open, file).bobcoins, 1);
});

test('the watcher reads once per burst of hooks, for the newest session, and tells only changes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const answers = { a: { bobcoins: 1, contextTokens: 10 }, b: null };
  const reads = [], told = [];
  const w = new BobUsageWatcher({
    read: (_agentId, sessionId) => { reads.push(sessionId); return answers[sessionId]; },
    changed: (agentId, usage) => told.push([agentId, usage?.bobcoins ?? null])
  });
  const hook = (event, session) => { w.noteHook('jim', event, session); };
  hook('PreToolUse', 'a'); hook('Stop', undefined);
  t.mock.timers.tick(1000);
  assert.deepEqual(reads, []);
  hook('PostToolUse', 'old'); hook('PostToolUse', 'a'); hook('Stop', 'a');
  t.mock.timers.tick(1000);
  hook('Stop', 'a'); t.mock.timers.tick(1000);
  assert.deepEqual([reads, told, w.get('jim')], [['a', 'a'], [['jim', 1]], answers.a]);
  hook('Stop', 'busy'); t.mock.timers.tick(1000);
  assert.equal(w.get('jim'), answers.a, 'locked: the last answer stands');
  hook('SessionStart', 'b'); t.mock.timers.tick(1000);
  assert.deepEqual([told.at(-1), w.get('jim')], [['jim', null], null], 'a new session starts unknown');
  hook('Stop', 'a'); t.mock.timers.tick(1000);
  hook('Stop', 'a'); w.forget('jim'); t.mock.timers.tick(1000);
  assert.deepEqual([told.slice(2), w.get('jim'), reads.length], [[['jim', 1], ['jim', null]], null, 5], 'a closed terminal is cleared, and not read');
});

test('a read that found the database held is made again, a limited number of times', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer, reads = 0;
  const w = new BobUsageWatcher({ read: () => { reads++; return answer; }, changed: () => {} });
  w.noteHook('jim', 'Stop', 's');
  t.mock.timers.tick(500); t.mock.timers.tick(1000);
  assert.deepEqual([reads, w.get('jim')], [2, null]);
  answer = { bobcoins: 2, contextTokens: 5 };
  for (let i = 0; i < 20; i++) t.mock.timers.tick(1000);
  assert.deepEqual([reads, w.get('jim')], [3, answer], 'no read after the answer');
  answer = undefined; reads = 0;
  w.noteHook('jim', 'Stop', 's');
  for (let i = 0; i < 20; i++) t.mock.timers.tick(1000);
  assert.deepEqual([reads, w.get('jim').bobcoins], [9, 2]);
  reads = 0;
  w.noteHook('jim', 'PostToolUse', 's'); t.mock.timers.tick(500);
  for (let i = 0; i < 7; i++) t.mock.timers.tick(1000);
  w.noteHook('jim', 'Stop', 's');
  for (let i = 0; i < 20; i++) t.mock.timers.tick(1000);
  assert.equal(reads, 17, 'the last hook of a turn gets every try');
});

test('after a compact, the size before it is not told: Bob saves the new one after the hooks', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let size = 120_000;
  const told = [];
  const w = new BobUsageWatcher({ read: () => ({ bobcoins: 1, contextTokens: size }), changed: (_id, usage) => told.push(usage.contextTokens) });
  w.noteHook('jim', 'Stop', 's'); t.mock.timers.tick(500);
  size = 122_000; // the summary request itself
  w.noteHook('jim', 'PostCompact', 's'); w.noteHook('jim', 'SessionStart', 's');
  t.mock.timers.tick(500); t.mock.timers.tick(1000);
  assert.deepEqual(told, [120_000]);
  size = 9_000;
  t.mock.timers.tick(1000);
  assert.deepEqual(told, [120_000, 9_000]);
  size = 9_500; // a compact that saved nothing is told in the end
  w.noteHook('jim', 'PostCompact', 's');
  for (let i = 0; i < 12; i++) t.mock.timers.tick(1000);
  assert.deepEqual(told, [120_000, 9_000, 9_500]);
});

test('a Bob in development keeps its sessions in another folder', () => {
  const dir = (env) => path.basename(path.dirname(bobDatabase(env)));
  assert.deepEqual([dir({ NODE_ENV: 'development' }), dir({}), dir(null)], ['dev-db', 'db', 'db']);
});

test('the figure reads as in Bob\'s footer, and an unknown window draws no gauge', () => {
  assert.deepEqual([0, 0.004, 0.4231, 12].map(fmtBobcoins), ['0.00', '<0.01', '0.42', '12.00']);
  assert.deepEqual(bobUsagePatch({ bobcoins: 1, contextTokens: 100 }), { bobcoins: 1, contextTokens: 100, contextLimit: undefined, progress: 0 });
  assert.equal(bobUsagePatch({ bobcoins: 1, contextTokens: 100, contextLimit: 200 }).progress, 4);
  assert.deepEqual(bobUsagePatch(null), { bobcoins: undefined, contextTokens: undefined, contextLimit: undefined, progress: 0 });
});

test('Bobcoins never enter the dollar ledger', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const wiring = src.slice(src.indexOf('const bobUsage = new BobUsageWatcher('));
  assert.doesNotMatch(wiring.slice(0, wiring.indexOf('\n});')), /engineUsage|telemetry|ledger|breaker/i);
  // The ledger's rows and the breaker's input are made in the beat, from the usage seam alone.
  const beat = src.slice(src.indexOf('function runBreakerBeat'), src.indexOf('hive.appendCostLedger(sample)'));
  assert.ok(beat.length > 100);
  assert.doesNotMatch(beat, /bobUsage|bobcoins/);
  assert.equal(src.split('appendCostLedger(').length, 2, 'one place writes the ledger');

  // And the seam has nothing for a Bob agent, whatever was read of it.
  const pushed = [];
  const seam = new EngineUsageFeed({ telemetryUsage: () => null, telemetryLive: () => null, emit: (...e) => pushed.push(e) });
  const w = new BobUsageWatcher({ read: () => ({ bobcoins: 5, contextTokens: 1 }), changed: () => {} });
  w.noteHook('jim', 'Stop', 's');
  w.look('jim');
  assert.equal(w.get('jim').bobcoins, 5);
  assert.deepEqual([seam.getAgentUsage('jim'), pushed], [null, []]);
  w.forget('jim');
});
