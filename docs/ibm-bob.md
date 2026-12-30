# IBM Bob in the office

IBM Bob can be any agent on the floor, Michael included. It runs on your own IBM Bob account.

## Start

1. In **Add agent**, choose **IBM Bob**. If Bob isn't installed, the agent's terminal shows a card with **Install**
   (`npm install -g @ibm/bob`, which needs Node 22.15 or later).
2. The first time, accept Bob's licence and sign in from its own screen. Bob opens your browser.
3. To run Michael on Bob, choose it as his engine during setup or in the Command Center.

The first Bob agent also adds a small plugin to Bob, in `~/.bob/plugins/munder-difflin/`. It carries live status,
steering, pause and hive mail, and does nothing in Bob sessions you start outside the app. **Settings → Agents & Models
→ IBM Bob** shows its state and can disconnect it, which removes the folder. Every office you have open shares this
plugin: disconnecting it in one also cuts off the Bob agents of the others, which then say so.

## Known limits

- **Spending limits don't cover Bob.** Bob counts in Bobcoins, not dollars. The app shows them for each agent but adds
  them to no total, and neither the spend breaker nor a token cap stops a Bob agent. The breaker still stops loops.
- **Michael doesn't see that cost.** The floor summary he reads shows 0 tokens and $0 for a Bob agent.
- **Bob chooses the model.** Its command line has no option for it.
- **A note waits for the next message.** One sent while Bob works (**steer**) reaches it with the next message, not in
  the middle of its turn.
- **Some commands always ask,** even in auto mode: `git push`, `rm -rf`, `git reset --hard` and others on Bob's own
  list. The agent then shows that it needs your approval, and waits for you.
- **Auto mode trusts the folder for good.** Hiring Bob in a folder marks it as trusted in Bob, even if you refused it
  before.

## What was tested

With Bob 2.2.0:

| | macOS | Windows | Linux |
|---|---|---|---|
| Test suite | Pass | Every Bob test passes | Pass |
| Hire from **Add agent**: Bob starts, with the plugin and the folder trusted | Pass | Pass | Pass |
| Bob starts the hive tools; disconnecting removes the plugin | Pass | Pass | Pass |
| Sign in, mail both ways, steer, pause, approval prompt, compact, restart, Michael on Bob | Pass | **Not tested** | **Not tested** |

Installing Bob from the card, with a real download, passes on macOS. Also not tested: the licence screen, and Michael
on Bob with Bob's own sandbox switched on.
