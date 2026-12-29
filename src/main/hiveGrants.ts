/**
 * The tokens that open an agent's hive folder to it through the hive tools
 * (resources/hive-mcp.cjs). One per start: it opens that agent's folder, for the orchestrator
 * also the shared files he keeps, and stops working when the agent stops.
 *
 * A grant is a file named after the token's hash, in a folder outside every
 * hive: no token is ever on disk, and none can reach the hive's git history.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface Grant {
  root: string;
  agentId: string;
  orchestrator: boolean;
  /** The app's process: a grant that outlived it (a crash) opens nothing. */
  pid: number;
}

const running = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

export class HiveGrants {
  /** agentId to its newest token. */
  private tokens = new Map<string, string>();

  constructor(readonly dir: string, private pid: number = process.pid) {}

  /** A token for this start of the agent. The one before it stops working. */
  issue(root: string, agentId: string, orchestrator = false): string {
    this.revoke(this.tokens.get(agentId));
    this.sweep();
    const token = randomBytes(32).toString('base64url');
    const grant: Grant = { root, agentId, orchestrator, pid: this.pid };
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.file(token), JSON.stringify(grant), { encoding: 'utf8', mode: 0o600 });
    this.tokens.set(agentId, token);
    return token;
  }

  /** The start that this token was issued for is over. By token, not by agent: an
   *  old terminal can close after the agent's next start. */
  revoke(token: string | undefined): void {
    if (token) rmSync(this.file(token), { force: true });
  }

  private file(token: string): string {
    return join(this.dir, `${createHash('sha256').update(token).digest('hex')}.json`);
  }

  /** Drop what an app that is no longer running left behind. */
  private sweep(): void {
    let names: string[] = [];
    try { names = readdirSync(this.dir); } catch { return; }
    for (const name of names) {
      const file = join(this.dir, name);
      try {
        if (!running((JSON.parse(readFileSync(file, 'utf8')) as Grant).pid)) rmSync(file, { force: true });
      } catch { /* gone, or not ours */ }
    }
  }
}
