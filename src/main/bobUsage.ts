/**
 * What a Bob agent's session used: its Bobcoins and context size, from the `costs` that Bob saves on the session's
 * row in ~/.bob/db/bob.db after every request (a subagent's cost is added to it). It is the figure of Bob's footer.
 *
 * Read only, by session id, and that one column only: the conversations in the same database are never read. The
 * hooks say which session is the agent's and when to look. The database is read where it lies: unlike Codex's
 * (codexMemory.ts), it is read only while Bob runs, so the shared memory file a read only open needs is there.
 *
 * This never reaches the usage feed, the breaker or the cost ledger, which count tokens and dollars.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { BobUsage } from '../shared/bobUsage';
import type { OpenSqlite } from './codexMemory';

/** The database of a Bob started with this environment: Bob keeps another one in development. */
export const bobDatabase = (env?: Record<string, string> | null): string =>
  join(homedir(), '.bob', env?.NODE_ENV === 'development' ? 'dev-db' : 'db', 'bob.db');

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The session's usage. Null when it can't be known: no database, no such session yet, or a format this app
 *  doesn't know. Undefined when Bob holds the database just now, so the last answer still stands. */
export function readBobUsage(sessionId: string, open: OpenSqlite, file: string): BobUsage | null | undefined {
  try {
    const db = open(file);
    try {
      const [row] = db.prepare('SELECT costs FROM tasks WHERE id = ?').all(sessionId) as { costs?: unknown }[];
      const costs = typeof row?.costs === 'string' ? JSON.parse(row.costs) as Record<string, unknown> | null : null;
      if (!isCount(costs?.cost) || !isCount(costs.contextTokens)) return null;
      const limit = costs.contextWindow;
      return { bobcoins: costs.cost, contextTokens: costs.contextTokens, ...(isCount(limit) && limit > 0 ? { contextLimit: limit } : {}) };
    } finally {
      db.close();
    }
  } catch (e) {
    return /database (table )?is locked/i.test((e as Error).message) ? undefined : null;
  }
}

/** Bob saves the cost before the hook of the same step, and a burst of tool calls needs one read. */
const READ_DELAY_MS = 500;
const READ_ON: ReadonlySet<string> = new Set(['SessionStart', 'PostToolUse', 'PostCompact', 'Stop']);
/** Only a compact's new context size is saved after its hooks: look again until it is there. */
const COMPACT_LOOKS = 8;
/** And a read that found the database held is made again: after the last hook of a turn, nothing else asks. */
const HELD_LOOKS = 8;
const LOOK_AGAIN_MS = 1000;

interface Look { sessionId: string; compactLooks: number; heldLooks: number; timer: ReturnType<typeof setTimeout> }

export class BobUsageWatcher {
  private readonly usage = new Map<string, BobUsage | null>();
  private readonly looks = new Map<string, Look>();

  constructor(private readonly deps: {
    read(agentId: string, sessionId: string): BobUsage | null | undefined;
    /** Told only when the answer changed. */
    changed(agentId: string, usage: BobUsage | null): void;
  }) {}

  /** A Bob agent's hook. A subagent's hooks carry the agent's own session id too. */
  noteHook(agentId: string, event: string, sessionId: string | undefined): void {
    if (!sessionId || !READ_ON.has(event)) return;
    const waiting = this.looks.get(agentId);
    if (waiting) {
      waiting.sessionId = sessionId;
      waiting.heldLooks = HELD_LOOKS;
      if (event === 'PostCompact') waiting.compactLooks = COMPACT_LOOKS;
      return;
    }
    this.lookIn(READ_DELAY_MS, agentId, sessionId, event === 'PostCompact' ? COMPACT_LOOKS : 0, HELD_LOOKS);
  }

  private lookIn(ms: number, agentId: string, sessionId: string, compactLooks: number, heldLooks: number): void {
    const timer = setTimeout(() => this.look(agentId), ms);
    timer.unref?.();
    this.looks.set(agentId, { sessionId, compactLooks, heldLooks, timer });
  }

  private look(agentId: string): void {
    const now = this.looks.get(agentId);
    this.looks.delete(agentId);
    if (!now) return;
    const usage = this.deps.read(agentId, now.sessionId);
    const before = this.usage.get(agentId);
    // Still the size before the compact: told now, it would ask for a second one.
    if (now.compactLooks > 0 && before && usage !== null && (usage?.contextTokens ?? Infinity) >= before.contextTokens) {
      this.lookIn(LOOK_AGAIN_MS, agentId, now.sessionId, now.compactLooks - 1, now.heldLooks);
      return;
    }
    if (usage === undefined) {
      if (now.heldLooks > 0) this.lookIn(LOOK_AGAIN_MS, agentId, now.sessionId, now.compactLooks, now.heldLooks - 1);
      return;
    }
    if (JSON.stringify(usage) === JSON.stringify(before)) return;
    this.usage.set(agentId, usage);
    this.deps.changed(agentId, usage);
  }

  /** The last answer, or null when there is none. */
  get(agentId: string): BobUsage | null { return this.usage.get(agentId) ?? null; }

  /** Its terminal is gone, and the next one may run another session or engine; or its hooks are, and nothing says
   *  when to read again. */
  forget(agentId: string): void {
    clearTimeout(this.looks.get(agentId)?.timer);
    this.looks.delete(agentId);
    const had = this.get(agentId);
    this.usage.delete(agentId);
    if (had) this.deps.changed(agentId, null);
  }
}
