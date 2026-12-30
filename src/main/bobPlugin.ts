/**
 * The Bob plugin that carries this app's hooks and hive tools: one folder of ours in
 * the person's `~/.bob/plugins/`, which Bob loads by itself. No other Bob file is
 * written. Why a plugin: docs/research/ibm-bob-harness.md, R4. Checked on Bob
 * Shell 2.2.0.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import type { BobPluginState } from '../shared/bobStatus';

const PLUGIN = 'munder-difflin';
const EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PreCompact', 'PostCompact',
  'PermissionRequest', 'PermissionResolved', 'Notification', 'Stop', 'SessionEnd'
];

const bobDir = (): string => join(homedir(), '.bob');
const pluginDir = (): string => join(bobDir(), 'plugins', PLUGIN);

function readJson(path: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';

/** Whole or not at all, and untouched when it already says this: Bob may be reading it. */
export function writeIfChanged(path: string, text: string): void {
  if (existsSync(path) && readFileSync(path, 'utf8') === text) return;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, 'utf8');
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** One hook line. Bob runs it with /bin/sh, or cmd.exe on Windows. The shell checks
 *  first that the app started this Bob: any other session, also one an agent runs in
 *  its shell, starts no process and still works after the app itself is gone.
 *  HIVE_BOB is set for Bob agents only; Bob sets BOBSHELL_CLI for the commands it runs. */
export function bobHookCommand(launcher: string, shim: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return `if defined HIVE_BOB if not defined BOBSHELL_CLI "${launcher}" "${shim}"`;
  const quote = (path: string): string => `'${path.replace(/'/g, `'\\''`)}'`;
  return `[ -z "$HIVE_BOB" ] || [ -n "$BOBSHELL_CLI" ] || ${quote(launcher)} ${quote(shim)}`;
}

/** Install or refresh the plugin. Throws when it cannot be written. False when the
 *  person switched it off in Bob, which is kept. */
export function installBobPlugin(command: string, server: { command: string; args: string[] }): boolean {
  const dir = pluginDir();
  const manifest = join(dir, 'plugin.json');
  const disabled = readJson(manifest)?.disabled === true;
  writeIfChanged(join(dir, 'hooks', 'hooks.json'), json({
    hooks: Object.fromEntries(EVENTS.map((event) => [event, [{ hooks: [{ type: 'command', command }] }]]))
  }));
  // What the person set on the server in Bob (switched off, a tool always allowed) is kept there.
  writeIfChanged(join(dir, 'mcp.json'), json({ mcpServers: { hive: { ...hiveServer(), type: 'stdio', ...server } } }));
  // Last: Bob takes the folder for a plugin once this file is there.
  writeIfChanged(manifest, json({
    name: PLUGIN,
    displayName: 'Munder Difflin',
    version: '1.0.0',
    description: 'Live status, steering and mail for Bob agents started by Munder Difflin. Does nothing in other sessions.',
    ...(disabled ? { disabled: true } : {})
  }));
  return !disabled;
}

function hiveServer(): Record<string, unknown> | undefined {
  const servers = readJson(join(pluginDir(), 'mcp.json'))?.mcpServers as Record<string, Record<string, unknown>> | undefined;
  return servers?.hive;
}

/** The person switched the hive tools off in Bob. */
export function bobHiveToolsOff(): boolean {
  return hiveServer()?.disabled === true;
}

/** Take the plugin away, with the data folder Bob made for it. */
export function removeBobPlugin(): void {
  rmSync(pluginDir(), { recursive: true, force: true });
  // Empty, and of no effect without the plugin: a running Bob that holds it is no failure.
  try { rmSync(join(bobDir(), 'plugins', '.data', PLUGIN), { recursive: true, force: true }); } catch { /* left behind */ }
}

const settings = (): Record<string, unknown> | null => readJson(join(bobDir(), 'settings', 'settings.json'));

/** The person switched off every global hook in Bob, a plugin's included. */
export function bobGlobalHooksOff(): boolean {
  return settings()?.disableGlobalHooks === true;
}

/** Nothing of ours runs in Bob any more. Not when only the hive server is gone: the hooks still report then. */
export function bobHooksGone(): boolean {
  return !readJson(join(pluginDir(), 'plugin.json')) || !existsSync(join(pluginDir(), 'hooks', 'hooks.json'));
}

/** Is the plugin in place, and does Bob let it work? */
export function bobPluginState(): BobPluginState {
  if (bobHooksGone() || !hiveServer()) return 'missing';
  if (readJson(join(pluginDir(), 'plugin.json'))?.disabled === true) return 'plugin-off';
  if (bobGlobalHooksOff()) return 'hooks-off';
  return bobHiveToolsOff() ? 'tools-off' : 'connected';
}

/** Disconnect for good. `save` keeps the choice and says whether it was kept: first, or
 *  the next agent start would put the plugin back. Returns what went wrong, or null. */
export function disconnectBob(save: (disconnected: boolean) => boolean): string | null {
  try {
    if (!save(true)) return 'the settings could not be saved';
    removeBobPlugin();
  } catch (e) {
    // Gone in part is gone for Bob, and has to be treated so.
    if (bobPluginState() === 'missing') return null;
    try { save(false); } catch { /* the plugin in place counts, not the saved choice */ }
    return (e as Error).message;
  }
  return null;
}

/** The version of the Bob at `bin`, from its package.json: running it would cost a
 *  second. Null for an install laid out another way. */
export function bobVersion(bin: string): string | null {
  let real = bin;
  try { real = realpathSync(bin); } catch { /* read as given */ }
  // npm links the command to <package>/dist/bob.js. On Windows it writes a script beside node_modules.
  for (const dir of [dirname(dirname(real)), join(dirname(real), 'node_modules', '@ibm', 'bob')]) {
    const pkg = readJson(join(dir, 'package.json'));
    if (pkg?.name === '@ibm/bob' && typeof pkg.version === 'string') return pkg.version;
  }
  return null;
}

/** Will Bob run hooks in this folder? It does so only in a folder it trusts: named by
 *  `--trust`, or in its own list, where an entry covers the folders inside it. */
export function bobTrustsFolder(cwd: string, args: readonly string[]): boolean {
  if (args.includes('--trust')) return true;
  const security = settings()?.security as { folderTrust?: { enabled?: unknown } } | undefined;
  if (security?.folderTrust?.enabled === false) return true;
  const folders = readJson(join(bobDir(), 'trustedFolders.json'))?.folders;
  if (!folders || typeof folders !== 'object') return false;
  let real = cwd;
  try { real = realpathSync(cwd); } catch { /* compared as given */ }
  return Object.entries(folders).some(([folder, level]) => {
    const root = level === 'TRUST_FOLDER' ? folder : level === 'TRUST_PARENT' ? dirname(folder) : null;
    if (root === null) return false;
    const inside = relative(root, real);
    return !/^\.\.([\\/]|$)/.test(inside) && !isAbsolute(inside);
  });
}
