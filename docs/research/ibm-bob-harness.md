# IBM Bob as a supported engine: feasibility and implementation plan

Date: 2026-12-28. Checked against Bob Shell 2.2.0 (`@ibm/bob`, commit `ec137e856`) on macOS, and this repo at
`2aaf5783a`.

## Verdict

**Feasible. Go.** A live spike ran the full loop unattended: launch with a brief, hook events, injected context, tool
denial, reading mail, replying, editing the project, resume and compact.

One finding shapes the design. **Bob's file tools cannot use the hive unattended, so Bob agents need a small set of
hive tools served over MCP.** With those, no Bob permission has to be loosened. The UI work stays small because most
screens are driven by one preset table.

| Area | Rating | Why |
|---|---|---|
| Launch, prompt, resume | Proven | Multi-line brief as one argument; same session id after `--resume` |
| Live status, steering, pause | Proven | Events, injected context and denial all worked |
| Hive mail | Proven with hive tools | File tools always prompt; shell writes fail in Bob's sandbox |
| UI | Good | Preset-driven, plus a known list of per-engine tables |
| Unattended auto mode | Partial | Some commands always ask, see R3 |
| Model choice | Partial | No `--model` flag; Bob picks the model |
| Cost and tokens | Partial | In Bobcoins; not in hooks, but readable from Bob's database |

## Spike results

Throwaway project, signed in by SSO, Bob's sandbox **on**. Six runs, about 1.95 Bobcoins.

| Test | Result |
|---|---|
| `bob --auto-approve --trust "<3-line brief>"` | Pass. First output after 0.6 s; the TUI stays open |
| Hook events and environment | Pass. Hooks inherit `AGENT_ID`; `session_id` is stable |
| `additionalContext` at `SessionStart` | Pass. The model repeated the injected codeword |
| `PreToolUse` deny | Pass. The model saw "Denied by operator." |
| `--resume <id> "<prompt>"` | Pass. Same id, `source: resume`, earlier context kept |
| Long bracketed paste, then Enter | Pass |
| `/compact` | Pass. Enter first accepts Bob's autocomplete, so it took two. With a space after the command the menu closes and one is enough (from `dist/bob.js`, still to be run live) |
| Hive read or write with file tools | **Prompts**, even with auto-approve and `outsideWorkspaceAllowed: true` |
| Hive read with the shell | Pass |
| Hive write with the shell | **Fails** in the sandbox (`file-write-create` denied) |
| Same permissions in the project's `.bob/settings.json` | **No effect** on the file read or the shell write |
| `--config-dir <agent folder>` | Loads hooks and MCP from it, but it **becomes the workspace**, so the real project counts as outside. Ruled out |
| Hive tools over MCP | Pass under auto-approve |
| MCP server environment | `AGENT_ID` is **not** inherited, and `${AGENT_ID}` in `env` is not expanded |
| Hook adds the agent id through `updatedInput` | Pass. This lets one server serve many agents |
| Cost per session from `~/.bob/db/bob.db` | Pass, read-only |

**Not tested:** hooks and MCP installed globally or as a plugin,
signed-out and licence screens, Windows, Linux, the sandbox switched off, and two Bob agents at once.

Beyond the spike, this assessment read `--help`, IBM's docs, and the installed `dist/bob.js`. Bob's internals can change
between releases.

## How Bob maps to this app

| The app needs | Bob 2.2.0 |
|---|---|
| Interactive TUI | `bob` (same as `bob chat`) |
| First prompt | Positional, like Codex, Grok and Pi: `positionalInitialPrompt: true` |
| Auto mode | `--auto-approve`, which has no effect in an untrusted folder, so also `--trust` |
| Resume | `--resume <task-id>`; the hook's `session_id` is that id |
| Hook events | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PreCompact`, `PostCompact`, `PermissionRequest`, `PermissionResolved`, `Notification`, `Stop`, `SessionEnd` |
| Inject context | `hookSpecificOutput.additionalContext` on `SessionStart`, `UserPromptSubmit`, `PostToolUse` |
| Deny a tool | `PreToolUse` with `permissionDecision: "deny"` |
| Compact and clear | `/compact`, `/clear` |
| Sign in | Browser SSO on first run, or `BOB_API_KEY`. No login or status subcommand |
| Install | `npm install -g @ibm/bob`, or IBM's shell and PowerShell installers |

**`Stop` cannot block in Bob, and that is fine.** Several comments in this repo describe a "Stop→drain", but
`hookServer.ts` now deliberately returns `{}` at `Stop` and leaves delivery to the renderer's idle-only path.

## Risks

### R1. Hive files are outside Bob's workspace (resolved by hive tools)

- File tools outside the workspace need explicit approval unless `approval.permissionOptions` allows it.
  Auto-approve does not override that, and by Bob's code a `PermissionRequest` hook cannot either.
- Bob's sandbox blocks shell writes unless the path is allowed.
- The spike could not grant either per project. Global grants would loosen every Bob session on the machine.

**Design: a small stdio MCP server named `hive`,** with only what an agent needs, such as `read_inbox`,
`send_message`, `mark_done`, `read_memory` and `write_memory`.

- The `PreToolUse` hook stamps the agent's identity on every `mcp__hive__*` call, overwriting any value the model sent.
- The identity should be a random per-spawn token issued by the app, because an agent id alone is guessable.
- The server resolves paths inside that agent's folder only, and refuses calls without a valid token. A Bob session
  outside the app therefore gets nothing.
- The Bob brief must name these tools in place of the file paths in the standard protocol text.

Bob tells the model that the call "was changed before execution" and shows the changed value, so the token is visible
to that agent. It must therefore grant nothing beyond the agent's own folder.

### R2. Automatic typing can approve a permission prompt

Bob's prompt opens with **Approve Once** selected. In the spike, a scripted message sent while a prompt was open
pressed Enter on it and approved a file write. An inbox nudge could do the same.

`canDeliverToAgent` types only when an agent is `idle` or `sleeping`, or quiet in two special states. So the fix is to set
`waiting` or `blocked` on `PermissionRequest` at once and hold it until `PermissionResolved`. The `Notification` event
comes 6 seconds later, which is too late to rely on. This needs its own test, including that the silence fallback cannot
turn the agent idle during a prompt.

### R3. Auto mode still stops on some commands

Bob always asks for its `askCommands` list (by default `git push`, `rm -rf`, `git reset --hard` and similar) and for
commands its security check flags. Keep that behaviour, and show the agent as needing approval.

### R4. Hooks and the hive server need a home

`--config-dir` is ruled out, and writing `.bob/` into the user's project would dirty their repo. That leaves:

1. **A Bob plugin** carrying `hooks/hooks.json` and, if supported, the MCP server. Cleanest, but untested, and it needs
   a trusted folder.
2. **Merging into the global files**, `settings.json` and `mcp.json` in `~/.bob/settings/`. Change only our entries,
   write atomically, back up once, refuse to touch a file that does not parse, and offer removal in Settings. Bob
   rewrites `settings.json` itself, so re-read just before writing.

In both cases the hook exits at once without `AGENT_ID` and `HIVE_SOCK`. Ordinary Bob sessions would only pay a brief
process start per event and an idle hive server.

### R5. No model flag

`bob` has no `--model`. A `BOB_SHELL_MODEL_TIER` variable (`fast`, `premium`, `ultra`) exists in the code but is
undocumented and depends on the account. Version 1 should show one choice, "Bob chooses the model".

### R6. Usage is in Bobcoins

The app's ledger is in dollars, so Bobcoins must **never** be added to it. Until Phase 4, token caps and the spend
breaker do not cover Bob agents. Loop detection does, because it uses `PostToolUse`, though Bob sends no `PostToolUse`
for a failed tool call.

### Smaller points

- Bob refuses to start inside another Bob session. Remove `BOB_SESSION` from the spawn environment.
- First run shows a licence agreement. The user must accept it; the app must not pass `--accept-license` for them.
- `--trust` permanently marks the project folder as trusted in Bob. Say so in the UI.
- Sessions started by the app appear in the user's Bob history.
- Node: the package says 22.15 or later, IBM's docs say 24 or later. The app's own Node 22 guidance is borderline.
- The IBM logo is a trademark. Use a neutral drawn glyph unless IBM's terms clearly allow the mark.

## Implementation plan

### Phase 0: live spike (done, one part left)

Before Phase 2, settle R4: install the hook and hive server as a plugin, then through the global files if that fails.
Close other Bob sessions first, because they share those settings. Run two Bob agents in one project at the same time.

### Phase 1: engine definition

| File | Change |
|---|---|
| `src/shared/agentProvider.ts` | Add `bob` to the type, `isAgentProvider`, `inferAgentProvider`, the shim union and the presets |
| `src/shared/engine.ts` | Name `IBM Bob`, monogram `Bo` |
| `src/shared/providerAutomation.ts` | `/compact` and `/clear` with a space that closes Bob's menu, Enter once the text shows in the input box, empty-box hint |
| `src/shared/bobCommands.ts` (new) | Command reference shown in the UI |
| `src/shared/modelCatalog.json` | One entry with no id: "Bob chooses the model" |
| `src/shared/cliLogin.ts` | Allowed sign-in hosts, taken from a signed-out run |
| `src/main/realtimeActions.ts`, `src/renderer/src/realtime/actions.ts` | Voice hiring |
| `src/shared/hire.ts` | Allow `bob` in shared hire files, if wanted |
| `src/core/spawnAgent.ts` | Drop `BOB_SESSION` for Bob |

Draft preset:

```ts
{
  id: 'bob',
  label: 'IBM Bob',
  defaultCommand: 'bob',
  commandGroups: BOB_COMMAND_GROUPS,
  autoModeFlag: '--auto-approve --trust',
  autoFlag: '--auto-approve --trust',
  autoStanceTokens: ['--auto-approve', '--yolo'],
  supportsModel: true,        // no modelFlag: see below
  hiveAware: false,
  bridge: { kind: 'hooks', shim: 'bob' },
  canReceiveInbox: true,      // relies on the hive tools from Phase 2
  positionalInitialPrompt: true,
  resumeFlag: '--resume',
  installCommand: 'npm install -g @ibm/bob',
  docsUrl: 'https://bob.ibm.com/docs/shell'
}
```

`supportsModel` must be **true** even without a flag. `modelProvidersForAgent` and `orchestratorEngineOptions` filter
on it, so `false` would hide Bob from the Command Center picker and disable it for Michael. With no `modelFlag`,
`buildSpawnCommand` adds nothing to the command.

`resumeStore.ts` needs no entry: Bob uses a database, so the id is attached unchecked, as with OpenCode.

### Phase 2: hook bridge and hive tools

In `src/main/hive.ts`:

1. Add `BOB_HOOK_SHIM`, modelled on `GROK_HOOK_SHIM` but without key renaming, since Bob already sends snake_case.
   It also stamps identity on `mcp__hive__*` calls, without losing a deny from the hook server.
2. Add `installBobHooks()` using the R4 outcome, with `installSharedShim` and a Windows form (`cmd /c`).
3. Add the `bob` branch to the bridge dispatch, and a Bob version of the protocol text that names the hive tools.
4. Handle `PermissionRequest` and `PermissionResolved` as in R2. The renderer side is in `hooks/useHive.ts`.

New `src/main/hive-mcp.cjs`: the stdio server. Add it to the copy list in `electron.vite.config.ts`, and run it with the
app's bundled Node launcher.

Goal, response style, identity, roster and steering then arrive through the existing hook replies.

### Phase 3: UI

| Screen | Work |
|---|---|
| Add Agent, Edit Agent | Appears from the preset. Fix the command placeholder, which falls back to `claude` |
| Command Center, Michael's engine | Appears from the preset |
| Onboarding | Appears from the preset. Add a `providerBlurb.bob` line |
| Settings → Prerequisites | Row is derived from the preset. Check install and version |
| Settings → Bob | Hook and hive tool status, with install and remove buttons |
| Agent card and monitor | "Needs your approval" while a Bob prompt is open. Show cost as unavailable, not $0.00 |
| Agent terminal | Missing-CLI card works from the preset. Sign-in happens in Bob's own screen |
| Logo | Add a `bob` path to `ProviderLogo.tsx`, and list it in `ATTRIBUTION.md` |

Add new strings to every locale with an `en.json` key tree, use the `DESIGN.md` tokens, and check light and dark themes.

`BOB_API_KEY` can start as a normal environment variable. A Keys screen entry can follow; general keys also need `--team-id`.

### Phase 4: usage (follow-up)

Add `src/main/bobUsage.ts`, modelled on `qwenUsage.ts`. Read `tasks.costs` for the agent's own task id, read-only,
through the existing `better-sqlite3` dependency. The spike confirmed `cost` and `contextTokens`; `contextWindow` was
empty. Show context size and a separately labelled Bobcoin figure. Treat an unknown schema as "not available". Consider
Bob's `--max-cost` as a per-agent cap.

### Phase 5: tests, docs, release

- Extend `agent-provider`, `provider-config`, `provider-automation`, `model-catalog` and `engine-availability` tests.
- New `bob-hooks.test.cjs`: user settings preserved, repeat install makes no change, unparseable file untouched, clean
  removal, shim inert without `AGENT_ID`, deny and context replies passed through, paths with spaces, Windows command.
- New `hive-mcp.test.cjs`: missing, wrong and forged identity refused, path traversal refused, message format matches
  the router.
- New delivery test: nothing is typed between `PermissionRequest` and `PermissionResolved`.
- Run `npm run typecheck` and `npm run test:focused`.
- Manual check on macOS, Windows and Linux: hire, receive mail, reply, steer, pause, restart and resume, run as Michael.
- Change "Twelve engines" to thirteen in `README.md`, `docs/index.html` and `docs/llms.txt`; update `CHANGELOG.md`.

## Suggested pull requests

1. **Engine, hook bridge and hive tools** (Phases 1 and 2, with tests). Not released alone.
2. **UI and docs** (Phases 3 and 5), with Before and After screenshots.
3. **Usage** (Phase 4).

## Done when

- A user with Bob installed can hire a Bob agent from Add Agent without typing a command.
- Its status changes live, it receives mail and replies through the hive, and it survives a restart.
- It can run Michael, or the UI says why it cannot.
- An automatic message can never answer a Bob permission prompt.
- Bob sessions outside the app behave as before, and our entries can be removed from Settings.

## Decisions needed

1. If the plugin route fails, is adding inert hook and MCP entries to the user's global Bob files acceptable?
2. Is it acceptable to ship before Bob's cost is covered by the spend breaker?

## Sources

- Bob Shell 2.2.0 package: `README.md`, `dist/bob.js`, `--help` output
- <https://bob.ibm.com/docs/ide/configuration/lifecycle-hooks> (omits several events that 2.2.0 supports)
- <https://bob.ibm.com/docs/shell/configuration/approval-settings>
- <https://bob.ibm.com/docs/shell/configuration/configuring>
- <https://bob.ibm.com/docs/shell/getting-started/install-and-setup>
- <https://bob.ibm.com/docs/shell/getting-started/start-bobshell-interactive>
- <https://bob.ibm.com/docs/shell/getting-started/start-bobshell-non-interactive>
- <https://bob.ibm.com/docs/shell/features/slash-commands>
- <https://bob.ibm.com/docs/shell/changelog>
