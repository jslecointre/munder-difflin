# IBM Bob as a supported engine: feasibility and implementation plan

Date: 2026-12-28. Checked against Bob Shell 2.2.0 (`@ibm/bob`, commit `ec137e856`) on macOS, and this repo at
`2aaf5783a`.

## Status

**Shipped:** phases 1 to 5: the engine, the plugin with its hooks and hive tools, the screens, usage in Bobcoins,
Michael on Bob, and the docs. The guide for users is [`docs/ibm-bob.md`](../ibm-bob.md), which also says what was tested on
each system.

**Not shipped:** Bob under the spend breaker or a token cap, `--max-cost` as a cap per agent, Bob's usage in
`fleet.json`, a choice of model, and a field for `BOB_API_KEY`.

The rest of this document is the assessment and plan as they were followed.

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

### Second run: the plugin

Bob 2.2.0 with a temporary home folder of its own, so no personal Bob setting was involved. 1.17 Bobcoins.

| Test | Result |
|---|---|
| Folder copied to `~/.bob/plugins/munder-difflin/` (`plugin.json`, `hooks/hooks.json`, `mcp.json`) | Pass. Listed as enabled at the next start, with no install command |
| Hooks from the plugin | Pass. All 11 events arrive, and hooks inherit `AGENT_ID` |
| Hive server from the plugin | Pass. It starts with each Bob session, even before sign-in |
| Name of a plugin's server | Bob adds a prefix: tools are `mcp__uQ8_hive__read_inbox`, not `mcp__hive__read_inbox` |
| Two agents in one project at once | Pass. Each got its own context and its own identity through `updatedInput` |
| Bob outside the app, same plugin | No agent id, no context, no inbox. See R4 for what the person sees |
| Folder marked as not trusted | Hooks and hive server do **not** run, and auto-approve is off. Bob itself works |
| `/clear` | Pass. `SessionEnd` then `SessionStart`, both `clear`, with a **new** session id |
| Approval refused | Bob then opens its own question (`ask_followup_question`) with "go ahead" selected. It sends `PreToolUse` but **no** `PermissionRequest` |
| Signed out | Trust question first, then the browser opens `https://bob.ibm.com/login`. No licence screen appeared |
| Plugin folder removed | Pass. No plugin, hook or server left; only an empty data folder in `plugins/.data/` |

The recorded payloads are in `test/fixtures/bob-hooks/events.json`.

### Third and fourth runs: the app's own hooks and mail

Bob 2.2.0, again with a home folder of its own, started by the app.

| Test | Result |
|---|---|
| Status, steer, pause, stop, approval prompt, window reload, restart | Pass |
| Esc on an approval, on Bob's question, or during a command | Pass. The agent is idle again, though a cancelled turn sends no `Stop` |
| Mail between two Bob agents, auto mode, sandbox on | Pass. Request, project edit, memory note and reply, with no approval prompt |
| One Bob reading the other's `memory.md` with the hive tools | Refused |
| The hive tools from a Bob outside the app | Refused, no valid token |
| `/clear`, then a hive write | Pass. The agent keeps its identity and its tools |

Bob's sandbox is **off** unless `sandbox.enabled` is set in its settings.

### Fifth run: usage, and disconnecting a running Bob

Bob 2.2.0, set up as before. 0.61 Bobcoins.

| Test | Result |
|---|---|
| Bobcoins and context size against Bob's footer: first turn, a subagent, `/compact`, a resumed session | Pass. The same figures each time |
| Disconnect in Settings while Bob runs | Pass. Its next turn sent no hook and had no hive tool, without a restart |
| Mail after that | Pass. Typed into the terminal and answered |

### Sixth run: Michael on Bob

Bob 2.2.0, set up as before, with Michael, one agent and one temp all on Bob. 2.93 Bobcoins, about 2.1 of them
Michael's.

| Test | Result |
|---|---|
| Start, then resume after an app restart | Pass. The orientation prompt typed during his first turn is taken |
| A request with two parts: one for an agent, one for a temp | Pass. Board line, two cards, mail, temp, both answers on the cards, report. About a minute, no approval prompt |
| Cards the app gave keys to in between | Pass. His later edits kept the keys and times |
| A new folder under `projects/` | Pass, with Bob's own shell and no prompt (sandbox off) |

### Seventh run: Windows and Linux, signed out

Bob 2.2.0 on clean Windows Server 2022, Ubuntu and Debian machines, in folders with spaces. No Bobcoins.

| Test | Result |
|---|---|
| Hire from **Add agent** (Windows, Ubuntu) | Pass. Bob starts, asks to sign in, and has the plugin and the trusted folder |
| Bob loads the plugin and starts the hive server | Pass. It asks the server for its tools before sign-in |
| Sign-in with no browser to open (Debian) | Pass. Bob prints the link, and the app reads it whole |
| Disconnect | Pass. The plugin is gone from Bob's list |

**Not tested:** the licence screen, and anything after sign-in on Windows and Linux.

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

- The `PreToolUse` hook stamps the agent's identity on every hive tool call, overwriting any value the model sent.
- The identity should be a random per-spawn token issued by the app, because an agent id alone is guessable.
- The server resolves paths inside that agent's folder only, and refuses calls without a valid token. A Bob session
  outside the app therefore gets nothing.
- The Bob brief must name these tools in place of the file paths in the standard protocol text.

Bob tells the model that the call "was changed before execution" and shows the changed value, so the token is visible
to that agent. It must therefore grant nothing the agent may not do anyway.

**Michael's token** opens more, because he keeps shared files: he may change `board.md`, `tasks.json` and the request
folders, and read the other agents' folders. The app changes `tasks.json` too, so he changes it one piece at a time with
`edit_file`, on the file as it is at that moment. A result that isn't a valid board is refused, and so is an edit while
the app writes. His folder is the harness home, so Bob's own tools reach `projects/` without the hive tools.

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

**Decision: a Bob plugin**, one folder at `~/.bob/plugins/munder-difflin/` carrying the hooks and the hive server.
It passed every test above, changes no file of the person's, and is removed by deleting the folder. Merging entries into
`settings.json` and `mcp.json` in `~/.bob/settings/` is not needed. `--config-dir` is ruled out, and writing `.bob/`
into the user's project would dirty their repo.

What the build has to respect:

- Match hive tools with any prefix, for example `^mcp__(\w+_)?hive__`. The prefix is Bob's own and may change.
- Refer to files as `${PLUGIN_ROOT}/...`. Bob fills it in for hook commands and for the server's `args`, `env` and `cwd`.
- The folder must be trusted, or Bob runs neither hooks nor server. Auto mode passes `--trust`; otherwise the app should
  say that live status is missing.
- Treat `ask_followup_question` as a question for the person, like `AskUserQuestion`.
- After a long paste, `UserPromptSubmit` carries only `[Pasted text #1 - 11 lines]`, not the text.
- Take the session id from every `SessionStart`, because `/clear` changes it.

**What ordinary Bob sessions see** while the plugin is installed: "Munder Difflin" in Bob's plugin list, a `hive` server
in its MCP list, and that server's tools offered to the model, which can call them but gets nothing without an identity.
Each event starts our hook, which must exit at once without `AGENT_ID` and `HIVE_SOCK`. Nothing is added to the
conversation.

### R5. No model flag

`bob` has no `--model`. A `BOB_SHELL_MODEL_TIER` variable (`fast`, `premium`, `ultra`) exists in the code but is
undocumented and depends on the account. Version 1 should show one choice, "Bob chooses the model".

### R6. Usage is in Bobcoins

The app's ledger is in dollars, so Bobcoins must **never** be added to it. Token caps and the spend breaker do not
cover Bob agents: Bob saves no token totals. Loop detection does, because it uses `PostToolUse`, though Bob sends no `PostToolUse`
for a failed tool call.

### Smaller points

- Bob refuses to start inside another Bob session. Remove `BOB_SESSION` from the spawn environment.
- First run shows a licence agreement. The user must accept it; the app must not pass `--accept-license` for them.
- `--trust` permanently marks the project folder as trusted in Bob. The hire form and Settings say so.
- A running Bob watches `~/.bob/plugins/` and reloads its hooks and servers when a plugin folder appears or goes (going
  was run live, appearing only read in the 2.2.0 code). So removing our plugin reaches running agents at once: the app
  then types their mail and shows their usage as not available.
- Bob opens the browser itself to sign in, and prints the link only when that fails.
- Sessions started by the app appear in the user's Bob history.
- A computer can have two Bobs, for example from Homebrew and from npm. The app starts the first one on the login shell's
  `PATH`, which can be the older one, so show the version it found.
- With `NODE_ENV=development`, as in this app's development build, Bob keeps its sessions in `~/.bob/dev-db`, not `db`.
- Node: the package says 22.15 or later, IBM's docs say 24 or later. The install step checks for 22.15.
- The IBM logo is a trademark. Use a neutral drawn glyph unless IBM's terms clearly allow the mark.

## Implementation plan

### Phase 0: live spike (done)

Both runs are above. R4 is settled: a plugin.

### Phase 1: engine definition

| File | Change |
|---|---|
| `src/shared/agentProvider.ts` | Add `bob` to the type, `isAgentProvider`, `inferAgentProvider`, the shim union and the presets |
| `src/shared/engine.ts` | Name `IBM Bob`, monogram `Bo` |
| `src/shared/providerAutomation.ts` | `/compact` and `/clear` with a space that closes Bob's menu, Enter once the text shows in the input box, empty-box hint |
| `src/shared/bobCommands.ts` (new) | Command reference shown in the UI |
| `src/shared/modelCatalog.json` | One entry with no id: "Bob chooses the model" |
| `src/shared/cliLogin.ts` | Allowed sign-in address: `https://bob.ibm.com/login` |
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
   It also stamps identity on hive tool calls (any prefix, see R4), without losing a deny from the hook server.
2. Add `installBobHooks()`, which writes the plugin folder from R4, with `installSharedShim` and a Windows form (`cmd /c`).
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
| Settings → Agents & Models, IBM Bob | Which Bob is started, hook and hive tool status, connect and disconnect. A disconnect lasts: starting an agent doesn't put the plugin back |
| Agent card and monitor | "Needs your approval" while a Bob prompt is open. Show cost as unavailable, not $0.00 |
| Agent terminal | Missing-CLI card works from the preset. Sign-in happens in Bob's own screen |
| Logo | Add a `bob` path to `ProviderLogo.tsx`, and list it in `ATTRIBUTION.md` |

Add new strings to every locale with an `en.json` key tree, use the `DESIGN.md` tokens, and check light and dark themes.

`BOB_API_KEY` can start as a normal environment variable. A Keys screen entry can follow; general keys also need `--team-id`.

### Phase 4: usage (follow-up)

`src/main/bobUsage.ts` reads `tasks.costs` for the agent's own session, read-only, after its hooks. Bob saves it after
every request and adds a subagent's cost to it, so it is the figure of Bob's footer. The monitor shows the Bobcoins and
the context size, or "not available" when the format is unknown. The window size is saved only sometimes, so the
context has a percent only then; without it, automatic compacting assumes 200,000 tokens, as for other engines.

Later: Bob's `--max-cost` as a per-agent cap.

### Phase 5: tests, docs, release

- Extend `agent-provider`, `provider-config`, `provider-automation`, `model-catalog` and `engine-availability` tests.
- New `bob-hooks.test.cjs`: user settings untouched, repeat install makes no change, clean removal, shim inert without `AGENT_ID`, deny and context replies passed through, paths with spaces, Windows command.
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

## Decisions

1. Bob ships before the spend breaker covers its cost, and the docs say so.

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
