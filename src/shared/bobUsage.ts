/** What Bob says one agent's session used. Bobcoins are IBM's own unit: never add them to dollars or tokens. */
export interface BobUsage {
  bobcoins: number;
  /** The session's context size now, in tokens. */
  contextTokens: number;
  /** Its window, which Bob saves only sometimes. */
  contextLimit?: number;
}

/** As Bob's own footer writes it. */
export function fmtBobcoins(n: number): string {
  return n > 0 && n < 0.01 ? '<0.01' : n.toFixed(2);
}

/** The fields of the window's agent that show it. Null (not known) clears them. */
export function bobUsagePatch(usage: BobUsage | null): { bobcoins?: number; contextTokens?: number; contextLimit?: number; progress: number } {
  const limit = usage?.contextLimit;
  return {
    bobcoins: usage?.bobcoins,
    contextTokens: usage?.contextTokens,
    contextLimit: limit,
    progress: usage && limit ? Math.min(8, Math.round((usage.contextTokens / limit) * 8)) : 0 // no gauge for a window nobody knows
  };
}
