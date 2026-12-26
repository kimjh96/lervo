# Hub removal: upgrade from 0.80.0

Status: `accepted`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Part of: [Hub removal](../hub-removal.md). It explains the decision, undo, and proof codes.

Two projects on the Mac used the Hub when this list began. They need different steps.

|                        | lervo                                                                       | argo                                                                        |
| ---------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Coordination mode      | `hub`                                                                       | `standalone` since 08:22Z on 2026-12-02                                     |
| Registered Node        | No                                                                          | It had one. Removed at 08:22Z                                               |
| Event format           | 21                                                                          | 20, not raised yet. Hold released                                           |
| Can detach with 0.80.0 | Yes                                                                         | Yes, by hand                                                                |
| Procedure              | [Part L](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339146808) | [Part A](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339146808) |

These facts are from Sena on #921 ([list](https://github.com/kimjh96/lervo/pull/921#issuecomment-7338934477), [correction](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339018775)). Reaching format 21 did not move lervo off the Hub.

Both parts count only together with the [edits Orin approved](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339253144). This page does not repeat the steps, so there is one copy of them.

**Where it stands.** This is what #921 said at 08:57Z on 2026-12-02:

- **argo:** steps A1 to A8 ran on the real argo, by [Sena's session in the main conversation](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339630454). Step A9, the first cycle, started and ran as `standalone` with `role: owner`. It ended with the same error as before the detach: all four values match ([Sena's report](https://github.com/kimjh96/lervo/pull/921#issuecomment-7340151772)). So it counts as **failed, not passed**, and does not block.
- **No undo:** [Yuna decided](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339614035) that argo is not undone. The earlier condition about two restart questions no longer applies.
- **lervo:** still in Hub mode. It starts only after argo is raised to 21 and checked.
- **One operator:** only [that session](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339670459) changes argo, lervo or the Hub.

**Before argo is raised to 21:** the failures were compared and match. Still to do: hold argo, wait for running work to end, and back it up again. The raise is **not reported** yet.

**A project is detached** when all of these hold:

- Its verdict is `role: owner`.
- Its publication is `configured`, or `unavailable` with its cause.
- One cycle started and ran as `standalone` with no write from another host.

A cycle that ends with the known error from before is recorded as failed, not as passed, and does not block. Any other error stops the work.

**The Hub may stop** only when lervo and argo are both detached, neither holds a lease, and a fresh check finds nothing else on the Mac that uses it. The six `nodes/prj_*` folders are part of that check.

## Case 1: lervo, Hub mode without a Node

### The trap

`knowledge-host-hub-candidates.ts` looks for a project's own settings in this order:

1. `nodes/<projectId>/config.json`.
2. If that is gone, `secrets/hub-sync.token`. It pairs the token with the Hub address of **any other checkout** on this Mac in Hub mode.

| What is moved                                             | What 0.80.0 does                                                                       |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| The whole `nodes/<projectId>` folder                      | Becomes `standalone`                                                                   |
| Only `config.json`, while another checkout is in Hub mode | **Stays on the Hub**, through that checkout's address. Sena's copy test shows it       |
| Only `config.json`, when no other checkout is in Hub mode | Becomes `standalone`, read from the code. A leftover token could return it later       |
| Only the token                                            | Stays in Hub mode and cannot connect, so it is read-only. The copy test shows the mode |

**So part L moves the whole folder.** Sena's copy tests pass with the other project on the Hub and off it. Part L uses `seed`, not `lervo upgrade --apply`: the upgrade can make commits and restart services, and the undo does not cover that.

### Path B: the Hub is already gone

| Step | Expected                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------- |
| 1    | 0.80.0 keeps Hub mode. When the lease ends, lervo's knowledge work is read-only and says why. Nothing crashes |
| 2    | The removal release ignores both files. The owner becomes `standalone` at the first check                     |
| 3    | The cycle resumes. Old files are reported once and left in place                                              |

## Case 2: argo, Hub mode with a Node

Before the detach, argo was held at format 20, its knowledge ran inside its Node, and the Node was registered to `hub:wsl-primary`. Both followers were pinned to v0.79.0.

### Path A: detach before the Hub stops

Part A is the procedure. An earlier version of this list removed the Node's registry entry first. Part A removes it **last**, and that is right:

- **The settings file.** A Node fails at its next start if its settings are gone. Part A stops the Node and moves its login file away first, so nothing starts it.
- **The knowledge service.** It takes argo over as soon as the registry entry is gone. Part A changes the mode before that.

#### Can a half-done detach be undone?

These are [Sena's results](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339575058).

| Stop after | Undo tested?                                        | Result                                                                                                                          |
| ---------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| A1         | Yes, on the real argo, once                         | The Node stopped, started again and was `ready` ([evidence](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339630454)) |
| A2         | **No**, as its own case. A copy has no real service | [Orin accepted it](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339628128). The undo is the same start as in A1      |
| A3         | Yes, on a copy, files only                          | Files identical                                                                                                                 |
| A4         | Yes, on a copy, files only                          | Files identical                                                                                                                 |
| A5         | Yes, on a copy, with `seed` under a hold            | Files identical, mode `hub` again                                                                                               |
| A6         | Yes, on a copy, with `seed`, and files only         | Files identical                                                                                                                 |

- **Not tested at any step from A3 on:** whether the real Node starts again after an undo. Yuna and Orin accepted this. Nobody undoes the real argo to find out.
- **Record counts:** part A's first count, 76,583, included [2 records the copy itself wrote](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339682585). A rebuilt copy gave the same checksums at the start, after `seed` and after the undo.
- **A2 cut off a running cycle.** Orin found that [it wrote no record and no commit](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339640972). argo was held.
- **After argo is raised to 21, never start the old Node.** It reads formats only up to 20. argo also does not go back to the Hub then. [Undo](undo.md) says when that may change.

From the first cycle on (A9, L6), an undo restores the mode only. Commits and pull requests of that cycle stay.

### Path B: the Hub is already gone, and the Node is still registered

This is the case the removal release must survive. Steps 1 and 2 are read from the code, not yet tried.

| Step | Expected                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------ |
| 1    | The old Node keeps running. It reports `hub_unavailable` and retries. It does not stop by itself |
| 2    | With 0.80.0, a format raise stays blocked by `reader_inventory_hub_unavailable`                  |
| 3    | The removal release updates the Node. The Node warns, starts and becomes `ready`                 |
| 4    | The owner becomes `standalone`                                                                   |
| 5    | Format rises to 21. Readers are the CLI and the Node. The Node's label matches the registry      |

## How we prove it

Never on the real lervo or argo. Sena makes one copy of each, the way Sena did for axli on #921: its own home, a clone without a remote, and no network. The copies hold made-up tokens. A test server on the same machine stands in for the Hub.

| Test                                                          | Must show                                                                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Case 1 on a copy of lervo                                     | Done by Sena with 0.80.0, without a cycle. Again with the removal release                                                                  |
| Case 1, moving only `config.json`, or only the token          | Done by Sena: the mode stays `hub`                                                                                                         |
| Case 2, path A, on a copy of argo                             | Done by Sena with 0.80.0, up to A6. See the undo table above                                                                               |
| Case 2, path B, on a copy of argo                             | Every step, with the Hub address answering nothing                                                                                         |
| Both, with a person's owner file                              | Read-only, reported, file unchanged byte for byte                                                                                          |
| Case 2 with a broken `hub` block                              | The Node starts                                                                                                                            |
| Case 2, a loop that throws or hangs at start                  | The upgrade refuses the Node                                                                                                               |
| `hubSyncEnabled` true and false, each with and without a Node | A registered Node is always checked                                                                                                        |
| Both, down to 0.80.0 again                                    | 0.80.0 reads the same files, the new health file included, and finds its Hub settings. It may call the Node not ready until it replaces it |
| Both, saved events                                            | All read, and the count is the same before and after                                                                                       |

With the removal release, the test server must get zero requests in every test.

The same cases also run as automatic tests with small made-up files, so they do not depend on the copies. No test today covers a token that stays after `config.json` goes.
