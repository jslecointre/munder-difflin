'use strict';

// IBM Bob and the hive: the tools server its plugin carries, the token its hook adds,
// and the mail and brief it gets. Bob itself is not run.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { exec, spawn } = require('node:child_process');
const loadTs = require('./load-ts.cjs');
const { removeHive } = require('./hive-cleanup.cjs');
const useOfficePaths = require('./office-paths.cjs');

const { HiveManager } = loadTs('src/main/hive.ts');
const { orchestratorEngineOptions } = loadTs('src/shared/engineOptions.ts');

const TOOL = 'mcp__uQ8_hive__write_file';

async function office(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md bob mail ')));
  const real = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = path.join(base, 'home');
  fs.mkdirSync(process.env.HOME);
  t.after(() => {
    for (const [k, v] of Object.entries(real)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    removeHive(base);
  });
  useOfficePaths(path.join(base, 'user data'));
  const typed = [];
  const hive = new HiveManager(() => path.join(base, 'harness'), (channel, m) => { if (channel === 'hive:terminalHandoff') typed.push(m.body); return true; });
  hive.setSharedBinDir(path.join(base, 'shared', 'bin'));
  await hive.ensureAgent({ id: 'god', name: 'Michael', provider: 'claude', cwd: base, isGod: true });
  const start = (id, launchArgs = ['--trust']) => hive.ensureAgent({ id, name: id, provider: 'bob', cwd: base }, { launchArgs, ptyId: `pty-${id}` });
  const plugin = path.join(base, 'home', '.bob', 'plugins', 'munder-difflin');
  return { base, hive, start, plugin, typed, dir: (id, ...p) => path.join(base, 'harness', 'hive', 'agents', id, ...p) };
}

/** One tool call as Bob makes it: the hook changes the input, then the server gets it. */
async function bobCalls(plugin, env, name, args, socket = 'nobody listens') {
  const hook = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8')).hooks.PreToolUse[0].hooks[0].command;
  const reply = await new Promise((resolve) => {
    const child = exec(hook, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env, HIVE_SOCK: socket }, maxBuffer: 1e8 }, (_e, stdout) => resolve(stdout ? JSON.parse(stdout) : null));
    child.stdin.on('error', () => {}); // outside the app the hook ends without reading
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: `mcp__uQ8_hive__${name}`, tool_input: args, session_id: 's' }));
  });
  const input = reply?.hookSpecificOutput?.updatedInput ?? args;
  const { command, args: serverArgs } = JSON.parse(fs.readFileSync(path.join(plugin, 'mcp.json'), 'utf8')).mcpServers.hive;
  const options = { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'inherit'] };
  // A .cmd starts only through a shell, which needs the quotes: these paths have spaces.
  const server = process.platform === 'win32'
    ? spawn([command, ...serverArgs].map((a) => `"${a}"`).join(' '), { ...options, shell: true })
    : spawn(command, serverArgs, options);
  const line = await new Promise((resolve) => {
    let out = '';
    server.stdout.on('data', (d) => { out += d; if (out.endsWith('\n')) resolve(out); });
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } })}\n`);
  });
  await new Promise((resolve) => { server.on('exit', resolve); server.stdin.end(); });
  const { result } = JSON.parse(line);
  return { ok: !result.isError, text: result.content[0].text };
}

test('a Bob agent writes its own hive folder, whole, and not the one of another Bob', async (t) => {
  const { start, plugin, dir } = await office(t);
  const one = await start('bob-1');
  const two = await start('bob-2');
  assert.deepEqual([one.degraded, two.degraded], [undefined, undefined]);
  const long = 'é'.repeat(400_000); // over what the hook sends to the app
  assert.equal((await bobCalls(plugin, one.env, 'write_file', { path: 'memory.md', content: long })).ok, true);
  assert.equal(fs.readFileSync(dir('bob-1', 'memory.md'), 'utf8'), long);
  assert.equal((await bobCalls(plugin, two.env, 'read_file', { path: dir('bob-2', 'handoff.md') })).ok, true);
  assert.match((await bobCalls(plugin, two.env, 'read_file', { path: dir('bob-1', 'memory.md') })).text, /Only your own hive folder/);
  // A token the model puts there is replaced by the agent's own.
  const forged = { path: 'who.txt', content: 'x', _token: one.env.HIVE_TOOLS_TOKEN };
  assert.equal((await bobCalls(plugin, two.env, 'write_file', forged)).ok, true);
  assert.deepEqual([fs.existsSync(dir('bob-1', 'who.txt')), fs.existsSync(dir('bob-2', 'who.txt'))], [false, true]);
});

test('no token, no access: outside the app, and once the terminal closed', async (t) => {
  const { hive, start, plugin } = await office(t);
  const { env } = await start('bob-1');
  const read = (e) => bobCalls(plugin, e, 'read_file', { path: 'memory.md' });
  assert.equal((await read(env)).ok, true);
  assert.match((await read({ HIVE_BOB: '' })).text, /No valid hive token/);
  assert.match((await read({ ...env, BOBSHELL_CLI: '1' })).text, /No valid hive token/, 'a Bob the agent runs in its shell');
  const twice = await start('bob-1'); // refused: that terminal still runs
  assert.equal(twice.env.HIVE_TOOLS_TOKEN, env.HIVE_TOOLS_TOKEN);
  assert.equal((await read(env)).ok, true, 'the running Bob keeps its access');
  hive.closeHiveTools('pty-bob-1');
  const again = await start('bob-1');
  assert.match((await read(env)).text, /no longer valid/, 'the start before');
  assert.equal((await read(again.env)).ok, true);
  hive.closeHiveTools('pty-bob-1');
  hive.closeHiveTools('pty-bob-1');
  assert.match((await read(again.env)).text, /no longer valid/);
});

test('a refused call stays refused, and the app never sees a token', async (t) => {
  const { start, plugin } = await office(t);
  const { env } = await start('bob-1');
  const net = require('node:net');
  const sock = process.platform === 'win32' ? `\\\\.\\pipe\\md-mail-${process.pid}` : path.join(os.tmpdir(), `md-mail-${process.pid}.sock`);
  const seen = [];
  let answer = {};
  const app = net.createServer((c) => {
    let text = '';
    c.setEncoding('utf8').on('data', (d) => { text += d; if (text.endsWith('\n')) { seen.push(JSON.parse(text)); c.end(JSON.stringify(answer)); } });
  });
  await new Promise((done) => app.listen(sock, done));
  t.after(() => app.close());
  const hook = (event, tool) => new Promise((resolve) => {
    const command = JSON.parse(fs.readFileSync(path.join(plugin, 'hooks', 'hooks.json'), 'utf8')).hooks[event][0].hooks[0].command;
    const child = exec(command, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env, HIVE_SOCK: sock } }, (_e, stdout) => resolve(stdout ? JSON.parse(stdout) : null));
    child.stdin.end(JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: { path: 'a', _token: 'forged' } }));
  });
  answer = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Paused' } };
  assert.deepEqual(await hook('PreToolUse', TOOL), answer);
  answer = { continue: false, stopReason: 'Halted' };
  const halted = (await hook('PreToolUse', TOOL)).hookSpecificOutput;
  assert.deepEqual([halted.permissionDecision, halted.updatedInput], ['deny', undefined]);
  answer = {};
  assert.deepEqual((await hook('PreToolUse', TOOL)).hookSpecificOutput.updatedInput, { path: 'a', _token: env.HIVE_TOOLS_TOKEN });
  assert.equal(await hook('PreToolUse', 'read_file'), null, "Bob's own tools are left alone");
  assert.equal(await hook('PreToolUse', 'mcp__team_hive__search'), null, 'and so is another server');
  assert.equal(await hook('PostToolUse', TOOL), null);
  assert.doesNotMatch(JSON.stringify(seen), /_token|forged/);
});

test("the person's own settings on the server are kept, and switched off is reported", async (t) => {
  const { hive, start, plugin } = await office(t);
  await start('bob-1');
  assert.equal(hive.canUseHiveFiles('bob-1'), true);
  hive.closeHiveTools('pty-bob-1');
  const file = path.join(plugin, 'mcp.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.mcpServers.hive.disabled = true;
  fs.writeFileSync(file, JSON.stringify(config));
  const r = await start('bob-1');
  assert.match(r.degraded, /can't answer mail.*switched off/);
  assert.equal(r.env.HIVE_TOOLS_TOKEN, undefined);
  assert.equal(hive.canUseHiveFiles('bob-1'), false, 'so it is not cleared: it could not hand off');
  assert.doesNotMatch(r.args.at(-1), /HIVE FILES/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.hive.disabled, true);
});

test('the brief and the identity send Bob to the hive tools, and no other engine', async (t) => {
  const { hive, start, base } = await office(t);
  const { args } = await start('bob-1');
  assert.match(args.at(-1), /HIVE FILES: .*"hive" MCP server/);
  assert.doesNotMatch(args.at(-1), /Shared memory:/, "another agent's memory is not open to it");
  assert.match(hive.sessionIdentity('bob-1'), /HIVE FILES:/);
  const codex = await hive.ensureAgent({ id: 'dev', name: 'Dev', provider: 'codex', cwd: base });
  assert.doesNotMatch(codex.args.at(-1), /HIVE FILES/);
  assert.match(codex.args.at(-1), /Shared memory:/);
  assert.doesNotMatch(hive.sessionIdentity('dev'), /HIVE FILES/);
});

test('mail goes to the inbox, or to the terminal while Bob runs no hooks', async (t) => {
  const { hive, start, dir, plugin, typed } = await office(t);
  const mail = () => fs.readdirSync(dir('bob-1', 'inbox')).filter((f) => f.endsWith('.json')).length;
  await start('bob-1');
  hive.send({ to: 'bob-1', act: 'request', subject: 'Paper', body: 'Count it.' }, 'god');
  assert.equal(mail(), 1);
  hive.setDemandWake(() => {}); // as the app does
  const { env, args, degraded } = await start('bob-1', []); // a folder Bob doesn't trust
  assert.match(degraded, /only in a folder it trusts/);
  assert.doesNotMatch(args.at(-1), /HIVE FILES/, 'the hive tools do not run there');
  assert.equal(hive.canUseHiveFiles('bob-1'), false);
  hive.send({ to: 'bob-1', act: 'request', subject: 'Paper', body: 'Again.' }, 'god');
  assert.deepEqual([mail(), typed], [1, ['Again.']]);

  hive.recordSession('bob-1', 'a-session'); // trusted while it ran: a hook arrived
  assert.equal((await bobCalls(plugin, env, 'read_file', { path: 'memory.md' })).ok, true);
  assert.match(hive.sessionIdentity('bob-1'), /HIVE FILES/);
  hive.send({ to: 'bob-1', act: 'request', subject: 'Paper', body: 'Third.' }, 'god');
  assert.deepEqual([mail(), typed.length], [2, 1]);
});

test('Bob is offered for Michael', () => {
  const bob = orchestratorEngineOptions('cannot run him').find((o) => o.value === 'bob');
  assert.deepEqual([bob.label, bob.disabled], ['IBM Bob', undefined]);
});

test('Michael on Bob changes the board and the cards, and loses that with the role', async (t) => {
  const { base, hive, plugin, dir } = await office(t);
  const root = path.join(base, 'harness', 'hive');
  const start = (id, isGod) => hive.ensureAgent({ id, name: id, provider: 'bob', cwd: base, isGod }, { launchArgs: ['--trust'], ptyId: `pty-${id}` });
  const board = (env) => bobCalls(plugin, env, 'write_file', { path: path.join(root, 'board.md'), content: '# Plan' });
  const { env, args } = await start('god', true);
  assert.match(args.at(-1), /HIVE FILES: .*edit_file.*For .*projects and every other project, use your own tools/);
  assert.match(args.at(-1), /Shared memory:/, "the others' memory is open to him");
  assert.match(hive.sessionIdentity('god'), /Change tasks\.json only with edit_file/);
  assert.equal((await board(env)).ok, true);
  const added = await bobCalls(plugin, env, 'edit_file', { path: path.join(root, 'tasks.json'), old_text: '[]', new_text: '[{"title":"Count the paper","status":"todo"}]' });
  assert.equal(added.ok, true, added.text);
  assert.equal(hive.tasks().tasks[0].title, 'Count the paper');
  assert.equal((await bobCalls(plugin, env, 'read_file', { path: dir('god', 'memory.md') })).ok, true);

  // Another agent has the role at the next start of the same terminal.
  const file = path.join(root, 'registry.json');
  const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
  registry.godId = 'pam';
  registry.agents.god.isGod = false;
  fs.writeFileSync(file, JSON.stringify(registry));
  const after = await start('god', false);
  assert.equal((await board(after.env)).ok, false);
  assert.equal((await board(env)).ok, false, 'nor with the token he had');
  assert.equal((await bobCalls(plugin, after.env, 'write_file', { path: 'memory.md', content: 'x' })).ok, true);
});

test('a Bob temp is not sent to memory files it cannot open', () => {
  const { memoryContextBlock } = loadTs('src/main/memoryIndex.ts');
  const { cloneBrief } = loadTs('src/main/workerLaunch.ts');
  assert.equal(memoryContextBlock('/hive', '/hive/memory-index.md', false, undefined, false), '');
  assert.doesNotMatch(memoryContextBlock('/hive', '/hive/memory-index.md', true, undefined, false), /memory\.md/);
  assert.match(memoryContextBlock('/hive', '/hive/memory-index.md', false), /memory\.md/);
  const pam = { id: 'pam', name: 'Pam', agentDir: '/hive/agents/pam', memoryPath: '/hive/agents/pam/memory.md', palace: false };
  assert.match(cloneBrief(pam), /Read the Rules part/);
  const told = cloneBrief({ ...pam, rules: '- Never push.' });
  assert.match(told, /- Never push\./);
  assert.doesNotMatch(told, /Read the Rules part/);
});
