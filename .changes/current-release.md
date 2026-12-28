<!-- lervo-release package="@lervo/cli" version="0.108.0" schema="1" -->

## What's changed

- A held owner decision or rejected rule is no longer dropped when more than 16 are held; each one stays for its 30 days and names its removal date a week before.
- A knowledge query after an edit of more than 100 files now reads only the edited files, and a query stopped by its deadline keeps the files it finished for the next one.
- A knowledge query right after an edit takes about 12% fewer instructions, with the same answers.
- A relation web refresh also notices a commit that ends while Git reads a checkout that keeps no log of HEAD.
- Agents and turn ends wait less while many work calls are pending: Lervo reads each kept owner message once instead of once for every call.
- An owner rule or decision whose captured text does not fit a rule is held and shown after the last attempt instead of being dropped, and line breaks or spaces around captured text no longer stop it from being stored.
- Answer a tool call within its set time while another process holds the knowledge store: a refused merge stays refused, and each check is recorded once.
- Background document upkeep no longer rewrites owner rule documents. The store never took those rewrites, so each cost an agent turn and stayed counted as waiting work.
- Background knowledge maintenance reads the repository once in one discovery instead of up to three times, and its cost log says how long the process was ready to run but waited.
- Background knowledge upkeep now records where convergence stood even when the cycle then gives way to an upgrade or another repository, and wakes on time for a scheduled retry.
- Define the attention recommendation texts once as named constants; the text shown does not change.
- Give no retry after the provider hooks fail their check, because the same change would fail again, and say to fix a file Lervo cannot merge before trying again.
- Give one command that ends the owner's hold and installs the provider hooks, instead of a retry that fails while the hold stands.
- Install provider hooks when two project starts overlap or an earlier start was cut off.
- Keep the wording of a refused hook undo in one named constant; the command answers as before.
- Prompts whose hook failed or was not served now end with the owner rules for every reply, and a prompt waits briefly for a free context server slot.
- Read the repository once for an attention report, beside its other reads, and find a workstream's newest snapshot without decoding a hundred events when it is a few events back
- Take the wording of the health line, the hook time report, the knowledge cycle slot, the owner-turn step and the landed-review work from one message catalog, with the shown text unchanged
- The check for decisions left proposed finds a cited record without listing every file name of the repository
- The Git hook refuses an AI session's commit or push, with a code and next step, when Lervo is missing or its check fails. For a person the hook answers the rule check itself and says so.
- The trial that refused an agent's step once so it could be read against its lessons ended at its early look: 1 of 28 such steps was sent without the break. The hold and the lervo knowledge lesson-comparison command are removed.
- The turn-end document check reads and stores only what changed, so its time no longer grows with the number of documents.
- The turn-end document check skips a Markdown link that leads to itself, instead of failing on every refresh.
