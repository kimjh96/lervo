<!-- lervo-release package="@lervo/cli" version="0.105.2" schema="1" -->

## What's changed

- An upgrade that waits for full-cycle admission behind another waiter now stays alive until it is admitted or its 15-minute deadline ends, instead of exiting without a receipt.
- Closing a finished sub-conversation now removes its worktree also when Git ignores files in it that no tool marked. Those files are kept for 30 days with the command that brings them back, and only another repository inside still keeps the folder.
- Keep the waiting provider_not_admitted finding when many provider candidates have a spent probe budget, instead of cutting it at the bound of 32 findings
- Leave documents that only wait for normalization out of canonical assessment, so normalization stages run and the normalization debt can fall
- Name why provider admission skipped each unprobed CLI, so a spent probe budget, a pause, or cached observation shows its code in provider-clis.json and in the provider_not_admitted finding
- Removing a conversation yourself no longer deletes what may be the only copy: it refuses while another repository sits in a folder Git ignores, and it keeps other ignored files for 30 days with the command that brings them back.
- Retire workstream notes: updates that add notes or appendNotes are refused with notes_retired, the next revision drops them, and compact context no longer replays them (ADR-0866).
- Starting a conversation no longer fails now and then with EEXIST while its worktree's cache is being prepared
- The daily owner rule report counts, per agent, the consequential actions no check finished in time, by cause, and whether a late check allowed or held them.
