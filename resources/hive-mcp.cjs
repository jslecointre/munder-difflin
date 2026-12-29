'use strict';

/**
 * The hive tools: an MCP server over stdio through which an agent reads and
 * writes its own hive folder, and the orchestrator the shared files he keeps. For an engine whose file tools stop for approval
 * there and whose sandbox blocks the shell (IBM Bob).
 *
 *   node hive-mcp.cjs <grants dir>
 *
 * One server may serve any agent, so each call carries a token (`_token`). The
 * app issues it per start (src/main/hiveGrants.ts) and the engine's hook adds it: the
 * model never needs to know about it, so the tool descriptions don't name it.
 * A token opens one agent's folder, and nothing without one. The orchestrator's says so in its grant.
 *
 * Runs as its own process on the app's Node: no dependency, no Electron, and
 * stdout is the protocol, so nothing else is printed there.
 */

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
/** What one call returns at most; `offset` reads on. */
const READ_CHARS = 100_000;
const WRITE_CHARS = 1_000_000;

/** Files of the hive root that PROTOCOL.md and the brief tell every agent to read. */
const SHARED_FILES = ['PROTOCOL.md', 'COMMANDS.md', 'board.md', 'tasks.json', 'fleet.json', 'registry.json', 'log.jsonl',
  'memory-index.md', 'connections/README.md', 'connections/state.json'];
/** The app's own files in an agent's folder. settings.json can hold keys, so it isn't read either. */
const APP_FILES = ['identity.md', 'cursor.json', 'settings.json'];
const UNREADABLE = ['settings.json'];
/** Where the app picks up each `.json` file as a request, at any moment. */
const REQUEST_FOLDERS = ['outbox', 'spawn-requests', 'connections/requests'];
/** The dot folders the protocol names. Any other dot file is the app's (.broker holds a key). */
const DOT_FOLDERS = ['inbox/.done', 'outbox/.sent', 'spawn-requests/.done', 'spawn-requests/.failed'];
const SKILLS = '.claude/skills';
/** What the orchestrator alone may change in the hive root: the plan, the cards, and new requests. */
const BOARD = 'board.md';
const TASKS = 'tasks.json';
const ORCHESTRATOR_REQUESTS = ['spawn-requests', 'compact-requests', 'clear-requests', 'archive-requests'];
/** Named without a folder, these are the shared ones for him: the app never looks for them in his own. */
const ORCHESTRATOR_SHARED = [BOARD, TASKS, ...ORCHESTRATOR_REQUESTS];
/** Where the app moves what it takes off the board. */
const ARCHIVES = ['board-archive.md', 'tasks-archive.json'];
/** Never a file: the app reads each as a folder. */
const FOLDERS = ['inbox', 'connections', 'connections/results', ...REQUEST_FOLDERS, ...DOT_FOLDERS];

/** An error the model is told about, as opposed to a bug. */
class Refused extends Error {}

const inside = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** The folder a token opens. The grant's file name is the token's hash, so the
 *  grants folder gives no token away. The app deletes the grant when the agent
 *  stops; one left by an app that crashed names a process that is gone. */
function agentFor(grantsDir, token) {
  if (typeof token !== 'string' || !/^[\w-]{20,200}$/.test(token)) throw new Refused('No valid hive token on this call.');
  let grant;
  try {
    grant = JSON.parse(fs.readFileSync(path.join(grantsDir, `${createHash('sha256').update(token).digest('hex')}.json`), 'utf8'));
    process.kill(grant.pid, 0);
  } catch (e) {
    // EPERM: the process is there, under another user.
    if (!grant || e.code !== 'EPERM') throw new Refused('This hive token is unknown or no longer valid.');
  }
  const root = fs.realpathSync.native(grant.root);
  const dir = fs.realpathSync.native(path.join(grant.root, 'agents', grant.agentId));
  return {
    root, dir, givenRoot: path.resolve(grant.root), start: path.join(path.resolve(grant.root), 'agents', grant.agentId),
    orchestrator: grant.orchestrator === true
  };
}

/** `p` with its links resolved, as far as it exists. The native call also gives
 *  the name on disk, whatever case or Windows spelling was asked for. */
function realish(p) {
  try { return fs.realpathSync.native(p); } catch (e) {
    if (e.code !== 'ENOENT') throw new Refused('That path cannot be opened.');
  }
  // A link to nowhere: writing through it would create its target.
  let link = null;
  try { link = fs.lstatSync(p); } catch { /* not there */ }
  if (link) throw new Refused('That path is a broken link.');
  return path.join(realish(path.dirname(p)), path.basename(p));
}

const outside = (agent, use) => {
  if (use === 'read') {
    return new Refused(`Only ${agent.orchestrator ? 'the folders in agents/ and the request folders are' : 'your own hive folder is'} open, and these shared files: ${SHARED_FILES.join(', ')}.`);
  }
  return new Refused(agent.orchestrator && use === 'write'
    ? `Only your own hive folder, ${BOARD}, ${TASKS} and new .json files in ${ORCHESTRATOR_REQUESTS.join(', ')} can be changed.`
    : 'Only your own hive folder can be changed.');
};

/** `rel` is `folder` or in it. */
const under = (rel, folder) => rel === folder || rel.startsWith(`${folder}/`);

/** `file` from `base`, with `/` on every system. */
const relFrom = (base, file) => path.relative(base, file).split(path.sep).join('/');

/** Throws for what belongs to the app in an agent's folder. `rel` is the path in it. */
function checkNotTheApps(rel, use) {
  // Windows and macOS disks ignore case.
  const low = rel.toLowerCase();
  const known = [...DOT_FOLDERS, ...(use === 'read' ? [SKILLS] : [])].find((d) => under(low, d));
  const plain = known ? low.slice(known.length) : low;
  if (plain.split('/').some((s) => s.startsWith('.')) || (process.platform === 'win32' && rel.includes(':'))
    || (use === 'read' ? UNREADABLE : APP_FILES).includes(low)) throw new Refused('That file belongs to the app.');
}

/** May the orchestrator use this path outside his own folder? `shared` is the path in the hive root. */
function orchestratorMay(shared, use) {
  const [top, second, ...rest] = shared.split('/');
  if (use === 'write') {
    return shared === BOARD || shared === TASKS
      || (ORCHESTRATOR_REQUESTS.includes(top) && !!second && !rest.length && /^[^.:][^:]*\.json$/i.test(second));
  }
  if (use !== 'read') return false;
  if (ORCHESTRATOR_REQUESTS.includes(top) || ARCHIVES.includes(shared)) return true;
  if (top !== 'agents' || second?.startsWith('.')) return false;
  checkNotTheApps(rest.join('/'), use);
  return true;
}

/**
 * The real path the agent means. Relative paths start at its own folder, but for
 * ORCHESTRATOR_SHARED; the protocol also names files by their full path. Checked after links are
 * resolved, so `..`, a link and an absolute path all meet the same test.
 * `use` is 'read', 'write', or 'move' for either end of a move.
 */
function locate(agent, given, use) {
  if (typeof given !== 'string' || !given.trim() || given.includes('\0')) throw new Refused('A path is needed.');
  const [top] = path.normalize(given.trim()).split(path.sep);
  const asked = path.resolve(agent.orchestrator && ORCHESTRATOR_SHARED.includes(top.toLowerCase()) ? agent.givenRoot : agent.start, given.trim());
  // Before the disk is touched: on Windows, looking at `\\host\share` signs in to that host.
  if (!inside(agent.givenRoot, asked) && !inside(agent.root, asked)) throw outside(agent, use);
  const real = realish(asked);
  if (!inside(agent.dir, real)) {
    // A link can lead out of the hive altogether.
    if (!inside(agent.root, real)) throw outside(agent, use);
    const shared = relFrom(agent.root, real);
    if (use === 'read' && SHARED_FILES.includes(shared)) return real;
    if (agent.orchestrator && orchestratorMay(shared, use)) return real;
    throw outside(agent, use);
  }
  const rel = relFrom(agent.dir, real);
  checkNotTheApps(rel, use);
  if (use !== 'read' && !rel) throw new Refused('That is your hive folder itself.');
  return real;
}

function textOf(args) {
  if (typeof args.content !== 'string') throw new Refused('`content` must be text.');
  if (args.content.length > WRITE_CHARS) throw new Refused(`At most ${WRITE_CHARS} characters in one call.`);
  return args.content;
}

const relTo = (agent, file) => relFrom(agent.dir, file);

/** In a folder where the app picks files up, the agent's own or the orchestrator's. */
const isRequest = (agent, file) => REQUEST_FOLDERS.some((d) => under(relTo(agent, file).toLowerCase(), d))
  || ORCHESTRATOR_REQUESTS.some((d) => under(relFrom(agent.root, file), d));

const isTasks = (agent, file) => relFrom(agent.root, file) === TASKS;

/** The app keeps no board it can't read, so none is written. */
function checkTasks(text) {
  let board;
  try { board = JSON.parse(text); } catch (e) { throw new Refused(`Not changed: ${TASKS} would no longer be valid JSON (${e.message}).`); }
  if (!Array.isArray(board?.tasks) || board.tasks.some((c) => !c || typeof c !== 'object' || Array.isArray(c))) {
    throw new Refused(`Not changed: ${TASKS} must stay an object whose "tasks" is a list of cards.`);
  }
}

/** A new file may be created here: not where a folder is meant. */
function checkFileName(agent, file, given) {
  if (/[\\/]\s*$/.test(given) || FOLDERS.includes(relTo(agent, file).toLowerCase())) throw new Refused('That is a folder. Give a file name in it.');
}

/** Whole or not at all: the router reads the outbox at any moment. The temp
 *  file's name is one the hive's git ignores (hiveRepo.ts). With `was`, only
 *  while the file still holds that. */
function writeWhole(file, text, was) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.hive-tools-${randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' });
    if (was !== undefined && fs.readFileSync(file, 'utf8') !== was) throw new Refused('The file was changed just now. Read it again.');
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

const PATH = { type: 'string', description: 'Relative to your hive folder (for example `memory.md`), or the full path the protocol gives.' };
const CONTENT = { type: 'string', description: 'The text.' };

const TOOLS = {
  list_files: {
    description: 'List a folder of your hive folder, such as `inbox`. Without a path: the hive folder itself.',
    properties: { path: PATH },
    required: [],
    run(agent, args) {
      const dir = locate(agent, args.path ?? '.', 'read');
      if (!fs.statSync(dir).isDirectory()) throw new Refused('That is a file. Use read_file.');
      const rel = relTo(agent, dir);
      const rows = [];
      for (const name of fs.readdirSync(dir).sort()) {
        const child = rel ? `${rel}/${name}` : name;
        try {
          const real = locate(agent, path.join(dir, name), 'read');
          const st = fs.statSync(real);
          rows.push(st.isDirectory() ? `${child}/` : `${child} (${st.size} bytes)`);
        } catch { /* the app's, or gone since */ }
      }
      return rows.join('\n') || 'Empty.';
    }
  },
  read_file: {
    description: 'Read a file of your hive folder: your messages, memory and handoff. Also the shared files the protocol names, such as `board.md` by its full path.',
    properties: { path: PATH, offset: { type: 'integer', minimum: 0, description: 'Where to start, in characters. For the rest of a long file.' } },
    required: ['path'],
    run(agent, args) {
      const file = locate(agent, args.path, 'read');
      if (!fs.statSync(file).isFile()) throw new Refused('That is not a file. Use list_files.');
      const text = fs.readFileSync(file, 'utf8');
      const from = Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0;
      const part = text.slice(from, from + READ_CHARS);
      const next = from + part.length;
      return next < text.length ? `${part}\n\n[${text.length - next} more characters: read on with offset ${next}]` : part;
    }
  },
  write_file: {
    description: 'Write a whole file in your hive folder, replacing what was there. To send a message, write one JSON file into `outbox/`.',
    properties: { path: PATH, content: CONTENT },
    required: ['path', 'content'],
    run(agent, args) {
      const text = textOf(args);
      const file = locate(agent, args.path, 'write');
      checkFileName(agent, file, args.path);
      if (isTasks(agent, file)) throw new Refused(`The app changes ${TASKS} too. Use edit_file, which keeps what it wrote.`);
      if (isRequest(agent, file) && fs.existsSync(file)) {
        throw new Refused('A file with that name is still waiting there. Use another name.');
      }
      writeWhole(file, text);
      return `Written: ${path.relative(agent.dir, file)}`;
    }
  },
  append_file: {
    description: 'Add text to the end of a file in your hive folder, such as `memory.md`.',
    properties: { path: PATH, content: CONTENT },
    required: ['path', 'content'],
    run(agent, args) {
      const text = textOf(args);
      const file = locate(agent, args.path, 'write');
      checkFileName(agent, file, args.path);
      if (isRequest(agent, file)) throw new Refused('The app may read that file at any moment. Write it whole with write_file.');
      if (isTasks(agent, file)) throw new Refused(`Use edit_file for ${TASKS}.`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, text, 'utf8');
      return `Added to ${path.relative(agent.dir, file)}`;
    }
  },
  edit_file: {
    description: 'Replace one piece of text in a file of your hive folder, such as a section of `handoff.md`. The rest of the file stays as it is now.',
    properties: {
      path: PATH,
      old_text: { type: 'string', description: 'The text to replace, exactly as in the file. It must be there once: add the lines around it if needed.' },
      new_text: { type: 'string', description: 'The text to put there. Empty removes it.' }
    },
    required: ['path', 'old_text', 'new_text'],
    run(agent, args) {
      const text = textOf({ content: args.new_text });
      if (typeof args.old_text !== 'string' || !args.old_text) throw new Refused('`old_text` must be the text to replace.');
      const file = locate(agent, args.path, 'write');
      if (isRequest(agent, file)) throw new Refused('The app may read that file at any moment. Write a new one with write_file.');
      const now = fs.readFileSync(file, 'utf8');
      const at = now.indexOf(args.old_text);
      if (at < 0) throw new Refused('`old_text` is not in the file as it is now. Read it again.');
      if (now.includes(args.old_text, at + 1)) throw new Refused('`old_text` is there more than once. Add the lines around it.');
      const next = now.slice(0, at) + text + now.slice(at + args.old_text.length);
      if (isTasks(agent, file)) checkTasks(next);
      writeWhole(file, next, now);
      return `Changed: ${path.relative(agent.dir, file)}`;
    }
  },
  move_file: {
    description: 'Move or rename a file inside your hive folder, for example a handled message to `inbox/.done/`.',
    properties: { from: PATH, to: PATH },
    required: ['from', 'to'],
    run(agent, args) {
      const from = locate(agent, args.from, 'move');
      let to = locate(agent, args.to, 'move');
      if (!fs.statSync(from).isFile()) throw new Refused('Only a file can be moved.');
      const folder = /[\\/]$/.test(args.to.trim()) || FOLDERS.includes(relTo(agent, to).toLowerCase())
        || (fs.existsSync(to) && fs.statSync(to).isDirectory());
      if (folder) to = locate(agent, path.join(to, path.basename(from)), 'move');
      if (fs.existsSync(to)) throw new Refused('There is already a file with that name.');
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.renameSync(from, to);
      return `Moved to ${path.relative(agent.dir, to)}`;
    }
  }
};

const toolList = () => Object.entries(TOOLS).map(([name, t]) => ({
  name,
  description: t.description,
  inputSchema: { type: 'object', properties: t.properties, required: t.required }
}));

/** Never the token, and no path but the one the agent gave. */
function explain(e) {
  if (e instanceof Refused) return e.message;
  if (e.code === 'ENOENT') return 'There is no such file.';
  return `The file could not be used (${e.code ?? 'error'}).`;
}

function callTool(grantsDir, params) {
  const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
  try {
    const agent = agentFor(grantsDir, args._token);
    return { content: [{ type: 'text', text: TOOLS[params.name].run(agent, args) }] };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: explain(e) }] };
  }
}

/** The reply to one JSON-RPC message, or null for a notification. */
function answer(grantsDir, msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string') {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } };
  }
  if (msg.id === undefined || msg.id === null) return null;
  const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  switch (msg.method) {
    case 'initialize':
      return ok({
        protocolVersion: PROTOCOL_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'hive', version: '1' }
      });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: toolList() });
    case 'tools/call':
      return Object.hasOwn(TOOLS, params.name) ? ok(callTool(grantsDir, params)) : fail(-32602, 'Unknown tool');
    default: return fail(-32601, 'Method not found');
  }
}

function serve(grantsDir) {
  const onLine = (line) => {
    if (!line.trim()) return;
    let msg;
    let reply;
    try { msg = JSON.parse(line); } catch { reply = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
    reply ??= answer(grantsDir, msg);
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  };
  // Not readline: from Node 24 it also ends a line at U+2028, which JSON text may hold.
  let rest = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    lines.forEach(onLine);
  });
}

if (require.main === module) {
  const grantsDir = process.argv[2];
  if (!grantsDir) {
    process.stderr.write('usage: hive-mcp.cjs <grants dir>\n');
    process.exit(2);
  }
  serve(grantsDir);
}
