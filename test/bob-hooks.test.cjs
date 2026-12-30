'use strict';

// IBM Bob's hooks: the plugin this app installs in ~/.bob/plugins, and the script it
// runs for each event. The events are recorded from Bob Shell 2.2.0.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { exec } = require('node:child_process');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');
const useOfficePaths = require('./office-paths.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { HookServer } = loadTs('src/core/hookServer.ts');
const { ControlRegistry } = loadTs('src/main/control.ts');
const { bobHookCommand, bobPluginState, bobTrustsFolder, bobVersion, disconnectBob, removeBobPlugin } = loadTs('src/main/bobPlugin.ts');

const EVENTS = require('./fixtures/bob-hooks/events.json');
const event = (name, tool, source) => EVENTS.find((e) => e.hook_event_name === name && (!tool || e.tool_name === tool)
  && (!source || e.source === source));
const POSIX = process.platform !== 'win32';

/** A hive and a home folder of its own, both with a space in the path. */
function setUp(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md bob-')));
  const home = path.join(base, 'home');
  const cwd = path.join(base, 'my project');
  for (const dir of [home, cwd]) fs.mkdirSync(dir);
  const real = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home;
  t.after(() => {
    for (const [k, v] of Object.entries(real)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    removeHive(base);
  });
  assert.equal(os.homedir(), home, 'the real home must not be touched');
  useOfficePaths(path.join(base, 'user data'));
  const hive = new HiveManager(() => path.join(base, 'harness'));
  hive.setSharedBinDir(path.join(base, 'shared bin'));
  const plugin = path.join(home, '.bob', 'plugins', 'munder-difflin');
  const spawnBob = (launchArgs = ['--auto-approve', '--trust']) =>
    hive.ensureAgent({ id: 'jim', name: 'Jim', provider: 'bob', cwd }, { launchArgs });
  return { home, cwd, hive, plugin, spawnBob };
}

const files = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
const hookCommand = (plugin, name) => JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8')).hooks[name][0].hooks[0].command;

/** Runs a hook line the way Bob does: through the system shell, the event on stdin. */
function runHook(command, payload, env) {
  return new Promise((resolve) => {
    const child = exec(command, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', AGENT_ID: '', HIVE_SOCK: '', HIVE_BOB: '', BOBSHELL_CLI: '', ...env }, timeout: 20_000 },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
  });
}

/** The app's hook server behind a socket, with what it told the rest of the app. */
async function office(t, { goal } = {}) {
  const control = new ControlRegistry();
  const seen = [];
  const sessions = [];
  const hive = { appendLog() {}, recordSession: (id, s) => sessions.push([id, s]), isGod: () => false, registry: () => ({ agents: { jim: { provider: 'bob' } } }) };
  const server = new HookServer(hive, () => null, () => ({ notifications: false }), control, undefined, () => goal ?? null,
    (id, name, _message, tool, source, _type, toolUseId) => seen.push({ id, event: name, tool, source, toolUseId }));
  const sock = POSIX ? path.join(os.tmpdir(), `md-bob-${process.pid}-${Date.now()}.sock`) : `\\\\.\\pipe\\md-bob-${process.pid}-${Date.now()}`;
  const listener = net.createServer((c) => {
    let input = '';
    c.setEncoding('utf8').on('error', () => {}).on('data', (d) => {
      input += d;
      if (input.endsWith('\n')) c.end(JSON.stringify(server.handle(JSON.parse(input))));
    });
  });
  await new Promise((done) => listener.listen(sock, done));
  t.after(() => listener.close());
  return { control, seen, sessions, env: { AGENT_ID: 'jim', HIVE_SOCK: sock, HIVE_BOB: '1' } };
}

test('every event Bob sends reaches the app, with its session, tool and tool call id', async (t) => {
  const { plugin, spawnBob } = setUp(t);
  const injected = await spawnBob();
  assert.equal(injected.degraded, undefined);
  assert.deepEqual([injected.env.HIVE_BOB, injected.env.BOBSHELL_CLI], ['1', '']);
  const { seen, sessions, env } = await office(t);
  for (const e of EVENTS) {
    const r = await runHook(hookCommand(plugin, e.hook_event_name), e, env);
    assert.deepEqual([r.code, r.stderr], [0, ''], e.hook_event_name);
  }
  assert.deepEqual(seen, EVENTS.map((e) => ({ id: 'jim', event: e.hook_event_name, tool: e.tool_name, source: e.source, toolUseId: e.tool_use_id })));
  assert.deepEqual(sessions, EVENTS.map((e) => ['jim', e.session_id]));
  const hooks = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.deepEqual([...new Set(EVENTS.map((e) => e.hook_event_name))].sort(), Object.keys(hooks).sort(), 'the recordings cover every installed event');
});

test('goal, style and a steer come back as context; a pause and a halt refuse the tool', async (t) => {
  const { plugin, spawnBob } = setUp(t);
  await spawnBob();
  const { control, env } = await office(t, { goal: 'Sell paper' });
  const run = async (e) => { const { stdout } = await runHook(hookCommand(plugin, e.hook_event_name), e, env); return stdout ? JSON.parse(stdout) : null; };

  const start = await run(event('SessionStart'));
  assert.equal(start.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(start.hookSpecificOutput.additionalContext, /<response_style>[\s\S]*Sell paper/);
  control.steer('jim', 'Use the blue paper');
  assert.equal(await run(event('PostToolUse', 'read_file')), null, "Bob ignores what comes inside a tool's result");
  const note = async (e) => (await run(e)).hookSpecificOutput.additionalContext;
  assert.match(await note(event('UserPromptSubmit')), /Use the blue paper$/);
  control.steer('jim', 'No, the red');
  control.steer('jim', 'And count it');
  const task = 'Count the paper';
  const subagent = { ...event('UserPromptSubmit'), prompt: task };
  await run({ ...event('PreToolUse', 'read_file'), tool_name: 'spawn_subagent', tool_input: { description: task } });
  await run(event('SessionStart', undefined, 'compact'));
  assert.doesNotMatch(await note(subagent), /red/, "a sub agent's prompt");
  assert.match(await note(event('UserPromptSubmit')), /No, the red\n\nAnd count it$/, 'every note, in order, also when the person interrupted: no Stop came');
  control.steer('jim', 'Stop counting');
  await run(event('Stop'));
  assert.match(await note(subagent), /Stop counting$/, 'a person may use the same words later');
  assert.equal(control.snapshot('jim').pendingSteers, 0);
  assert.equal(await run(event('Stop')), null, 'nothing to say');

  control.pause('jim', true);
  const paused = (await run(event('PreToolUse', 'read_file'))).hookSpecificOutput;
  assert.equal(paused.permissionDecision, 'deny');
  assert.match(paused.permissionDecisionReason, /Paused by operator/);

  control.halt('jim');
  const halted = (await run(event('PreToolUse', 'read_file'))).hookSpecificOutput;
  assert.deepEqual([halted.permissionDecision, /Halted by the operator/.test(halted.permissionDecisionReason)], ['deny', true]);
  assert.equal((await run(event('UserPromptSubmit'))).decision, 'block');
  assert.equal(await run(event('Stop')), null);
});

test('a Bob session outside the app is left alone, and a missing app never fails a hook', async (t) => {
  const { plugin, spawnBob } = setUp(t);
  await spawnBob();
  const e = event('PreToolUse', 'read_file');
  const quiet = { code: 0, stdout: '', stderr: '' };
  assert.deepEqual(await runHook(hookCommand(plugin, 'PreToolUse'), e, {}), quiet);
  assert.deepEqual(await runHook(bobHookCommand('/gone/hive-node', '/gone/bob-hook.cjs'), e, {}), quiet, 'the app was deleted');
  const nobody = POSIX ? path.join(os.tmpdir(), 'md-bob-nobody.sock') : '\\\\.\\pipe\\md-bob-nobody';
  assert.deepEqual(await runHook(hookCommand(plugin, 'PreToolUse'), e, { AGENT_ID: 'jim', HIVE_SOCK: nobody, HIVE_BOB: '1' }), quiet, 'the app is closed');
});

test('a Bob that an agent runs in its shell does not report as that agent', async (t) => {
  const { plugin, spawnBob } = setUp(t);
  await spawnBob();
  const { seen, env } = await office(t);
  const e = event('Stop');
  await runHook(hookCommand(plugin, 'Stop'), e, { ...env, BOBSHELL_CLI: '1' }); // run by a Bob agent
  await runHook(hookCommand(plugin, 'Stop'), e, { ...env, HIVE_BOB: '' }); // run by an agent on another engine
  assert.deepEqual(seen, []);
});

test('a question the app refuses is not taken for one on screen', async (t) => {
  const { control, seen, env } = await office(t);
  const { plugin, spawnBob } = setUp(t);
  await spawnBob();
  const ask = event('PreToolUse', 'ask_followup_question');
  for (const refuse of [() => {}, () => control.pause('jim', true), () => { control.pause('jim', false); control.halt('jim'); }]) {
    refuse();
    await runHook(hookCommand(plugin, 'PreToolUse'), ask, env);
  }
  assert.deepEqual(seen.map((s) => s.tool), ['ask_followup_question', undefined, undefined]);
});

test('the hook line survives any folder name', () => {
  assert.equal(bobHookCommand('/a b/hive-node', "/O'Neil $(x)/hook.cjs", 'darwin'), `[ -z "$HIVE_BOB" ] || [ -n "$BOBSHELL_CLI" ] || '/a b/hive-node' '/O'\\''Neil $(x)/hook.cjs'`);
  assert.equal(bobHookCommand('C:\\a b\\hive-node.cmd', 'C:\\a b\\hook.cjs', 'win32'), 'if defined HIVE_BOB if not defined BOBSHELL_CLI "C:\\a b\\hive-node.cmd" "C:\\a b\\hook.cjs"');
});

test('installing twice changes nothing, and removing leaves the rest of ~/.bob as it was', async (t) => {
  const { home, plugin, spawnBob } = setUp(t);
  const bob = path.join(home, '.bob');
  const other = path.join(bob, 'plugins', 'someone-else', 'plugin.json');
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.mkdirSync(path.join(bob, 'settings'));
  fs.writeFileSync(other, '{"name":"someone-else"}');
  fs.writeFileSync(path.join(bob, 'settings', 'settings.json'), '{ "mine": true }');
  const before = files(bob);

  await spawnBob();
  assert.deepEqual(files(plugin), [path.join('hooks', 'hooks.json'), 'mcp.json', 'plugin.json'], 'no temporary file is left');
  const stamp = () => files(plugin).map((f) => fs.statSync(path.join(plugin, f)).ino);
  const first = stamp();
  await spawnBob();
  assert.deepEqual(stamp(), first, 'not written again');

  fs.mkdirSync(path.join(bob, 'plugins', '.data', 'munder-difflin'), { recursive: true }); // Bob makes this one
  removeBobPlugin();
  assert.deepEqual(files(bob), before);
  assert.deepEqual(fs.readdirSync(path.join(bob, 'plugins', '.data')), []);
  assert.equal(fs.readFileSync(path.join(bob, 'settings', 'settings.json'), 'utf8'), '{ "mine": true }');
  removeBobPlugin();
});

test('a damaged plugin is repaired, and one switched off in Bob stays off and is reported', async (t) => {
  const { plugin, spawnBob } = setUp(t);
  await spawnBob();
  const good = files(plugin).map((f) => fs.readFileSync(path.join(plugin, f), 'utf8'));
  for (const f of files(plugin)) fs.writeFileSync(path.join(plugin, f), '{ half');
  assert.equal((await spawnBob()).degraded, undefined);
  assert.deepEqual(files(plugin).map((f) => fs.readFileSync(path.join(plugin, f), 'utf8')), good);

  const manifest = path.join(plugin, 'plugin.json');
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(good[2]), disabled: true }));
  assert.match((await spawnBob()).degraded, /switched off in Bob/);
  assert.equal(JSON.parse(fs.readFileSync(manifest, 'utf8')).disabled, true);
});

test('Bob still starts when the plugin cannot be written, and the person is told', async (t) => {
  const { home, hive, spawnBob } = setUp(t);
  fs.mkdirSync(path.join(home, '.bob'));
  fs.writeFileSync(path.join(home, '.bob', 'plugins'), 'a file in the way');
  const r = await spawnBob();
  assert.equal(r.args.length, 1, 'the brief');
  assert.match(r.degraded, /no live status.*could not be written/);
  assert.deepEqual(hive.takeDegraded().map((n) => [n.agentId, n.reason]), [['jim', 'bob-hooks']]);
});

test('a folder Bob does not trust is reported, because Bob runs no hooks there', async (t) => {
  const { home, cwd, hive, spawnBob } = setUp(t);
  assert.match((await spawnBob([])).degraded, /only in a folder it trusts/);
  assert.deepEqual(hive.agentsWithoutHooks(), ['jim']);
  hive.recordSession('jim', 'a-session'); // the person trusted it, and a hook arrived
  assert.deepEqual(hive.agentsWithoutHooks(), []);
  const trust = (folders) => { fs.mkdirSync(path.join(home, '.bob'), { recursive: true }); fs.writeFileSync(path.join(home, '.bob', 'trustedFolders.json'), JSON.stringify({ version: 1, folders })); };
  const parent = path.dirname(cwd);
  for (const [folders, trusted] of [
    [{ [cwd]: 'TRUST_FOLDER' }, true],
    [{ [parent]: 'TRUST_FOLDER' }, true],
    [{ [path.join(parent, 'sibling')]: 'TRUST_PARENT' }, true],
    [{ [cwd]: 'DONT_TRUST' }, false],
    [{ [`${cwd} 2`]: 'TRUST_FOLDER', [path.join(cwd, 'src')]: 'TRUST_FOLDER' }, false]
  ]) {
    trust(folders);
    assert.equal(bobTrustsFolder(cwd, []), trusted, JSON.stringify(folders));
  }
  assert.equal(bobTrustsFolder(cwd, ['--trust']), true);
  fs.mkdirSync(path.join(home, '.bob', 'settings'));
  fs.writeFileSync(path.join(home, '.bob', 'settings', 'settings.json'), '{"security":{"folderTrust":{"enabled":false}}}');
  assert.equal(bobTrustsFolder(cwd, []), true, 'the person turned the trust check off');
  fs.writeFileSync(path.join(home, '.bob', 'settings', 'settings.json'), '{"disableGlobalHooks":true}');
  assert.match((await spawnBob()).degraded, /disableGlobalHooks/);
});

test('Settings: connect, disconnect while an agent runs, and a start that keeps it disconnected', async (t) => {
  const { hive, plugin, spawnBob, cwd } = setUp(t);
  assert.equal(bobPluginState(), 'missing');
  assert.equal(hive.connectBob(), true);
  assert.equal(bobPluginState(), 'connected');

  await spawnBob();
  hive.recordSession('jim', '0123456789abcdef0123456789abcdef');
  assert.deepEqual([hive.agentsWithoutHooks(), hive.canUseHiveFiles('jim')], [[], true]);
  assert.deepEqual(hive.bobAgentsCutOff(['jim']), []);
  fs.rmSync(path.join(plugin, 'mcp.json'));
  assert.deepEqual([bobPluginState(), hive.bobAgentsCutOff(['jim'])], ['missing', []], 'the hooks still report');
  assert.equal(disconnectBob(() => true), null);
  assert.deepEqual(hive.bobAgentsCutOff(['jim']), ['jim'], 'also when another office did it');
  hive.bobDisconnected(['jim'], true);
  assert.deepEqual(hive.bobAgentsCutOff(['jim']), [], 'told once');
  assert.deepEqual([bobPluginState(), hive.agentsWithoutHooks(), hive.canUseHiveFiles('jim')], ['missing', ['jim'], false]);
  const [notice] = hive.takeDegraded();
  assert.deepEqual([notice.agentId, notice.reason], ['jim', 'bob-hooks']);
  assert.match(notice.message, /disconnected in Settings/);
  hive.recordSession('jim', '0123456789abcdef0123456789abcdef');
  hive.bobDisconnected(hive.bobAgentsCutOff(['jim']), false);
  assert.match(hive.takeDegraded()[0].message, /by another office or by hand/);

  const start = await hive.ensureAgent({ id: 'jim', name: 'Jim', provider: 'bob', cwd }, { launchArgs: ['--trust'], bobDisconnected: true });
  assert.match(start.degraded, /disconnected in Settings/);
  assert.equal(fs.existsSync(plugin), false);

  hive.connectBob(); // by another copy of the app, whose settings are its own
  const works = await hive.ensureAgent({ id: 'jim', name: 'Jim', provider: 'bob', cwd }, { launchArgs: ['--trust'], bobDisconnected: true });
  assert.equal(works.degraded, undefined);
});

test('Settings: a disconnect that could not be done, or not be kept, says so and changes nothing', (t) => {
  const { hive, plugin } = setUp(t);
  hive.connectBob();
  assert.match(disconnectBob(() => false), /could not be saved/);
  assert.match(disconnectBob(() => { throw new Error('locked'); }), /locked/);
  assert.equal(bobPluginState(), 'connected');
  if (!POSIX || process.getuid() === 0) return;
  const locked = [path.join(plugin, 'hooks'), plugin];
  const saved = [];
  for (const dir of locked) fs.chmodSync(dir, 0o500);
  try { assert.match(disconnectBob((off) => { saved.push(off); return true; }), /EACCES|EPERM/); } finally { for (const dir of locked) fs.chmodSync(dir, 0o700); }
  assert.deepEqual([bobPluginState(), saved], ['connected', [true, false]]);
  fs.rmSync(path.join(plugin, 'mcp.json'));
  for (const dir of locked) fs.chmodSync(dir, 0o500);
  try { assert.match(disconnectBob(() => true), /EACCES|EPERM/, 'its hooks still report'); } finally { for (const dir of locked) fs.chmodSync(dir, 0o700); }
});

test('Settings: what the person switched off in Bob is named', (t) => {
  const { hive, home, plugin } = setUp(t);
  hive.connectBob();
  const change = (file, edit) => { const v = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}; edit(v); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)); };
  change(path.join(plugin, 'mcp.json'), (v) => { v.mcpServers.hive.disabled = true; });
  assert.equal(bobPluginState(), 'tools-off');
  change(path.join(home, '.bob', 'settings', 'settings.json'), (v) => { v.disableGlobalHooks = true; });
  assert.equal(bobPluginState(), 'hooks-off');
  change(path.join(plugin, 'plugin.json'), (v) => { v.disabled = true; });
  assert.equal(bobPluginState(), 'plugin-off');
  assert.equal(hive.connectBob(), false, 'connecting keeps their choice');
});

test('Settings: the version comes from the Bob that was found', (t) => {
  const { cwd } = setUp(t);
  const install = (dir, version, name = '@ibm/bob') => {
    fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }));
    fs.writeFileSync(path.join(dir, 'dist', 'bob.js'), '');
  };
  install(path.join(cwd, 'lib'), '2.2.0');
  assert.equal(bobVersion(path.join(cwd, 'lib', 'dist', 'bob.js')), '2.2.0');
  install(path.join(cwd, 'npm', 'node_modules', '@ibm', 'bob'), '2.1.0'); // Windows: bob.cmd beside node_modules
  assert.equal(bobVersion(path.join(cwd, 'npm', 'bob.cmd')), '2.1.0');
  install(path.join(cwd, 'other'), '9.9.9', 'other');
  assert.equal(bobVersion(path.join(cwd, 'other', 'dist', 'bob.js')), null);
  assert.equal(bobVersion(path.join(cwd, 'gone')), null);
});
