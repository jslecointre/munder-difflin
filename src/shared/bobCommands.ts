/**
 * Command reference for IBM Bob Shell, from the command table and `--help` of 2.2.0.
 *
 * Same shape as the Claude/Codex references, so the Command Center and the
 * generated hive command guide can render it.
 */
import type { CmdGroup } from './claudeCommands';

/** Every command and alias built into 2.2.0, whether or not the reference lists it. */
export const BOB_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'bug', 'clear', 'close', 'compact', 'compress', 'condense', 'copy', 'docs', 'editor', 'exit', 'export', 'help', 'history',
  'hooks', 'info', 'init', 'login', 'logout', 'logs', 'manage-secrets', 'mcp', 'mode', 'model', 'new', 'permissions',
  'plugins', 'processes', 'quit', 'resume', 'rewind', 'rollback', 'sandbox', 'settings', 'signin', 'skills', 'status',
  'summarize', 'task', 'team', 'terminal-setup', 'tier', 'trust', 'undo', 'usage', 'vim'
]);

export const BOB_COMMAND_GROUPS: CmdGroup[] = [
  {
    title: 'SESSION',
    items: [
      { cmd: '/clear', kind: 'slash', desc: 'Start a new task with an empty context.' },
      { cmd: '/compact', kind: 'slash', desc: 'Summarise the conversation to free up context.', usage: '/compact keep the current task and next step' },
      { cmd: '/resume', kind: 'slash', desc: 'Browse and resume previous conversations.' },
      { cmd: '/rollback', kind: 'slash', desc: 'Roll the conversation back to an earlier prompt.' },
      { cmd: '/undo', kind: 'slash', desc: 'Undo your last prompt and the file changes made since.' },
      { cmd: '/export', kind: 'slash', desc: 'Export the current task to a file.', usage: '/export markdown notes.md' },
      { cmd: 'bob --resume <task-id>', kind: 'cli', desc: 'Resume a task by its id, or the latest one without an id.' },
      { cmd: 'bob --list-tasks', kind: 'cli', desc: 'List the tasks that can be resumed.' }
    ]
  },
  {
    title: 'MODES & PERMISSIONS',
    items: [
      { cmd: '/mode', kind: 'slash', desc: 'Switch the active mode.' },
      { cmd: '/permissions', kind: 'slash', desc: "View and change this folder's trust level." },
      { cmd: '/sandbox', kind: 'slash', desc: "Manage the sandbox's network and domain settings." },
      { cmd: 'bob --auto-approve --trust', kind: 'cli', desc: 'Launch with tools approved and the folder trusted. Munder uses this when Auto Mode is on.' }
    ]
  },
  {
    title: 'TOOLS & WORKFLOW',
    items: [
      { cmd: '/status', kind: 'slash', desc: 'Show the task status, usage and version.' },
      { cmd: '/init', kind: 'slash', desc: 'Analyse the codebase and write its AGENTS.md files.' },
      { cmd: '/skills', kind: 'slash', desc: 'Insert a skill into the prompt.' },
      { cmd: '/mcp', kind: 'slash', desc: 'Manage the configured MCP servers.' },
      { cmd: '/hooks', kind: 'slash', desc: 'Manage the configured hooks.' },
      { cmd: '/processes', kind: 'slash', desc: 'View the running shell processes of all tasks.' }
    ]
  }
];
