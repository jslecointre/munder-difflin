/** What Settings shows about IBM Bob (`bob:status`). */

/** Our plugin in the person's Bob: not there, working, or stopped by a setting in Bob. */
export type BobPluginState = 'missing' | 'connected' | 'plugin-off' | 'hooks-off' | 'tools-off';

export interface BobStatus {
  /** The Bob that agents start, or null when none was found. */
  path: string | null;
  version: string | null;
  plugin: BobPluginState;
  /** The person disconnected it here, so an agent's start does not connect it again. */
  disconnected: boolean;
  /** Bob agents running now. */
  running: number;
}
