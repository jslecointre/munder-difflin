/**
 * Is a question for a person open in this agent's terminal right now?
 *
 * 0.5.3 bug 19. An agent that calls AskUserQuestion draws a multiple choice
 * menu and waits. To the app that looked like any other tool call: PreToolUse
 * arrived, the agent read as `working`, and then the terminal went silent
 * because a menu waiting for a person prints nothing. Twelve seconds of silence
 * is the evidence both delivery paths trust to mean "the turn is over", so the
 * inbox nudge was typed into the menu and the Return that ends every delivery
 * picked whichever option was highlighted. Nobody was at the keyboard.
 *
 * Silence cannot tell a finished turn from a waiting menu, and neither can the
 * idle Notification, which fires for both. The tool call can: the menu is open
 * from the question tool's PreToolUse until something proves it closed.
 *
 * Shared by the two writers that type into a terminal, the renderer's queue
 * drain (useHive.ts) and the main process wake watchdog (workerWake.ts), so
 * they cannot disagree about it. No electron import and no store import.
 *
 * An approval prompt is the same kind of menu, and worse to answer by accident:
 * IBM Bob's opens on "Approve Once", so one Return runs the action. An engine
 * that reports its prompt (PermissionRequest, PermissionResolved) is held from
 * the first event, seconds before its Notification and for as long as it stays.
 */

/** Tools that put a menu in front of a person and block until it is answered.
 *  ExitPlanMode is the plan approval menu, the same shape as a question.
 *  ask_followup_question is IBM Bob's: it also asks one after an approval is
 *  refused, with "go ahead" selected and no PermissionRequest. */
const BOB_QUESTION = 'ask_followup_question';
export const HUMAN_QUESTION_TOOLS: readonly string[] = ['AskUserQuestion', 'ExitPlanMode', BOB_QUESTION];

export function isHumanQuestionTool(tool: string | undefined): boolean {
  return !!tool && HUMAN_QUESTION_TOOLS.includes(tool);
}

/** Each is proof that no approval prompt is left: the session is over, or a new one.
 *  Not Stop: a background sub agent's prompt stays open after its parent's turn ends. */
const APPROVALS_GONE: readonly string[] = ['SessionStart', 'SessionEnd'];

/** What a reloaded window needs to know again: the menu open in each agent's terminal. */
export interface OpenMenus { questions: Array<[string, string]>; approvals: Array<[string, string[]]> }

/** How an agent with a menu up reads. `blocked` for an approval on any agent: only
 *  the person can answer it. A question escalates only on the orchestrator. */
export function menuStatus(menus: Pick<OpenQuestionTracker, 'isOpen' | 'needsApproval'>, agentId: string, isGod: boolean | undefined):
  { status: 'blocked' | 'waiting'; action: string; carrying: undefined } | null {
  if (menus.needsApproval(agentId)) return { status: 'blocked', action: 'needs your approval', carrying: undefined };
  if (menus.isOpen(agentId)) return { status: isGod ? 'blocked' : 'waiting', action: 'asking a question', carrying: undefined };
  return null;
}

export type QuestionEffect = 'open' | 'close' | null;

/** What one hook event means for the agent's open question.
 *
 *  Only the question tool's OWN PostToolUse closes it. A sub agent runs beside
 *  its parent and reports under the parent's id, so another tool finishing, or
 *  a SubagentStop, says nothing about the parent's menu.
 *
 *  Stop, UserPromptSubmit and SessionStart close it because each is proof the
 *  menu is gone: the turn ended, a person typed a new prompt, or the process is
 *  a new one. They cover the dismissed menu, where no PostToolUse is sent. */
export function questionEffect(event: string | undefined, tool: string | undefined): QuestionEffect {
  if (event === 'PreToolUse') return isHumanQuestionTool(tool) ? 'open' : null;
  if (event === 'PostToolUse') return isHumanQuestionTool(tool) ? 'close' : null;
  if (event === 'Stop' || event === 'UserPromptSubmit' || event === 'SessionStart') return 'close';
  return null;
}

export class OpenQuestionTracker {
  /** agentId to the question tool that is open. */
  private open = new Map<string, string>();
  /** agentId to its unresolved approval prompts, by tool use id ('' when the engine
   *  gives none). A list, because a sub agent's prompt reports under its parent's
   *  id: resolving one says nothing about the other. */
  private approvals = new Map<string, string[]>();
  /** Agents whose turn has ended: the next prompt is a person's, not a sub agent's. */
  private turnOver = new Set<string>();
  /** Told on every open and close, so a screen can say what a queue waits on. */
  private heard = new Set<() => void>();

  subscribe(fn: () => void): () => void {
    this.heard.add(fn);
    return () => { this.heard.delete(fn); };
  }

  private told(): void { for (const fn of [...this.heard]) { try { fn(); } catch { /* a screen's fault is its own */ } } }

  /** Feed every hook event. Returns the effect so a caller can react to the edge. */
  note(agentId: string | undefined, event: string | undefined, tool: string | undefined, source?: string, toolUseId?: string): QuestionEffect {
    if (!agentId) return null;
    const effect = questionEffect(event, tool);
    const was = this.isOpen(agentId);
    if (effect === 'open') this.open.set(agentId, tool as string);
    // A dismissed Bob question sends its PostToolUse, so a prompt beside one is a sub agent's.
    else if (effect === 'close' && !(event === 'UserPromptSubmit' && this.open.get(agentId) === BOB_QUESTION)) this.open.delete(agentId);
    this.noteApproval(agentId, event, source, toolUseId);
    if (event === 'Stop') this.turnOver.add(agentId);
    else if (event === 'UserPromptSubmit') this.turnOver.delete(agentId);
    if (this.isOpen(agentId) !== was) this.told();
    return effect;
  }

  private noteApproval(agentId: string, event: string | undefined, source: string | undefined, id = ''): void {
    // A compaction starts a session too, in the same process: its prompts are still up.
    if (event === 'SessionStart' && source === 'compact') return;
    let left = this.approvals.get(agentId) ?? [];
    if (event === 'PermissionRequest') left = id && left.includes(id) ? left : [...left, id];
    else if (event === 'PermissionResolved') {
      const at = left.includes(id) ? left.indexOf(id) : id ? left.indexOf('') : 0;
      left = left.filter((_, i) => i !== at);
    } else if (event === 'PostToolUse' && id) left = left.filter((x) => x !== id); // it ran, so it was approved
    // A sub agent of Bob starts with a prompt of its own under its parent's id, so a
    // prompt inside a turn ends only the approvals that have no id to be ended by. One
    // after a turn is a person's, and clears an approval whose end was never reported.
    else if (event === 'UserPromptSubmit') left = this.turnOver.has(agentId) ? [] : left.filter((x) => x !== '');
    else if (event && APPROVALS_GONE.includes(event)) left = [];
    if (left.length) this.approvals.set(agentId, left);
    else this.approvals.delete(agentId);
  }

  snapshot(): OpenMenus {
    return { questions: [...this.open], approvals: [...this.approvals] };
  }

  /** Take another tracker's state in place of this one's. */
  restore(menus: OpenMenus): void {
    this.open = new Map(menus.questions);
    this.approvals = new Map(menus.approvals);
    this.told();
  }

  /** A menu owns this agent's input: a question or an approval prompt. */
  isOpen(agentId: string | undefined): boolean {
    return !!agentId && (this.open.has(agentId) || this.approvals.has(agentId));
  }

  /** The menu is an approval prompt, which only the person can answer. */
  needsApproval(agentId: string | undefined): boolean {
    return !!agentId && this.approvals.has(agentId);
  }

  /** The agent's terminal is gone, and its menu with it. */
  forget(agentId: string): void {
    const was = this.isOpen(agentId);
    this.open.delete(agentId);
    this.approvals.delete(agentId);
    if (was) this.told();
  }
}

/**
 * Drop the hold of every agent whose terminal is gone. `listed` is whether the
 * listing ANSWERED: a listing that failed and a floor with no terminals both
 * arrive as an empty list, and they are opposite facts. Dropping a hold is the
 * dangerous direction, it is what lets a delivery press Return into a menu, so
 * a failed listing forgets nothing and the next poll decides.
 *
 * A function, not three lines inside an effect, so that a test can RUN it with
 * a failed listing. The first test for this only read the source text, and it
 * passed whether or not the guard did anything (Creed's review).
 */
export function forgetExitedTerminals(
  tracker: OpenQuestionTracker,
  agents: ReadonlyArray<{ id: string; ptyId?: string | null }>,
  listing: { listed: boolean; liveIds: ReadonlySet<string> }
): string[] {
  if (!listing.listed) return [];
  const forgotten: string[] = [];
  for (const a of agents) {
    if (a.ptyId && !listing.liveIds.has(a.ptyId) && tracker.isOpen(a.id)) { tracker.forget(a.id); forgotten.push(a.id); }
  }
  return forgotten;
}
