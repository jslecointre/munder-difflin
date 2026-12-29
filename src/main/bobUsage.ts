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

export const bobDatabase = (): string => join(homedir(), '.bob', 'db', 'bob.db');

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** The session's usage. Null when it can't be known: no database, no such session yet, or a format this app
 *  doesn't know. Undefined when Bob holds the database just now, so the last answer still stands. */
export function readBobUsage(sessionId: string, open: OpenSqlite, file = bobDatabase()): BobUsage | null | undefined {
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

export class BobUsageWatcher {
  private readonly usage = new Map<string, BobUsage | null>();
  private readonly pending = new Map<string, { sessionId: string; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly deps: {
    read(sessionId: string): BobUsage | null | undefined;
    /** Told only when the answer changed. */
    changed(agentId: string, usage: BobUsage | null): void;
  }) {}

  /** A Bob agent's hook. */
  noteHook(agentId: string, event: string, sessionId: string | undefined): void {
    if (!sessionId || !READ_ON.has(event)) return;
    const waiting = this.pending.get(agentId);
    if (waiting) { waiting.sessionId = sessionId; return; }
    const timer = setTimeout(() => this.look(agentId), READ_DELAY_MS);
    timer.unref?.();
    this.pending.set(agentId, { sessionId, timer });
  }

  private look(agentId: string): void {
    const sessionId = this.pending.get(agentId)?.sessionId;
    this.pending.delete(agentId);
    const usage = sessionId ? this.deps.read(sessionId) : undefined;
    if (usage === undefined || JSON.stringify(usage) === JSON.stringify(this.usage.get(agentId))) return;
    this.usage.set(agentId, usage);
    this.deps.changed(agentId, usage);
  }

  /** The last answer, or null when there is none. */
  get(agentId: string): BobUsage | null { return this.usage.get(agentId) ?? null; }

  /** Its terminal is gone. */
  forget(agentId: string): void {
    clearTimeout(this.pending.get(agentId)?.timer);
    this.pending.delete(agentId);
    this.usage.delete(agentId);
  }
}
