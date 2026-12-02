# Hub removal: upgrade from 0.80.0

Status: `proposed`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Part of: [Hub removal](../hub-removal.md). It explains the decision, undo, and proof codes.

Two projects on the Mac still use the Hub. They need different steps.

|                        | lervo                                                                       | argo                                                                        |
| ---------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Coordination mode      | `hub`                                                                       | `hub`                                                                       |
| Registered Node        | No                                                                          | Yes                                                                         |
| Event format           | 21                                                                          | 20, held                                                                    |
| Can detach with 0.80.0 | Yes                                                                         | Yes, by hand                                                                |
| Procedure              | [Part L](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339146808) | [Part A](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339146808) |

These facts are from Sena on #921 ([list](https://github.com/kimjh96/lervo/pull/921#issuecomment-7338934477), [correction](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339018775)). Reaching format 21 did not move lervo off the Hub.

Both parts count only together with the [edits Orin approved](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339253144). This page does not repeat the steps, so there is one copy of them.

**Order:** [argo first](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339259157). Sena moves no argo file until Orin confirms Sena's answer to [two restart questions](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339405553). lervo comes after argo. Its waiting memory work (`pli_210443ad`) is copied, so it waits for nothing else. Never both at once.

**A project is detached** when its verdict is `role: owner`, its publication is `configured`, or `unavailable` with its cause, and one cycle started and ran as `standalone` with no write from another host. A cycle that ends with the known error from before is recorded as failed, not as passed, and does not block. Any other error stops the work.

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

Facts from Sena on #921: argo is held at format 20, and both followers are pinned to v0.79.0. Its Node runs an older runtime and is registered to `hub:wsl-primary`. Its knowledge runs inside that Node.

### Path A: detach before the Hub stops

Part A is the procedure. An earlier version of this list removed the Node's registry entry first. Part A removes it **last**, and that is right:

- **The settings file.** A Node fails at its next start if its settings are gone. Part A stops the Node and moves its login file away first, so nothing starts it.
- **The knowledge service.** It takes argo over as soon as the registry entry is gone. Part A changes the mode before that.

**A half-done detach.** The argo copy tests cover the settings move and `seed` (A4, A5), and then the registry entry (A6). The undo gave the same settings files, and the same number of records with the same last record. A2 and A3, the real service, cannot be tested on a copy, so A1 tries a stop and a start first. Between A2 and A7 nothing serves argo, and argo is held, so its knowledge work waits. **Not confirmed yet:** that an undo works after a stop at each of A2 to A6. Sena is asked to confirm it.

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
| Case 2, path A, on a copy of argo                             | Done by Sena with 0.80.0, up to A6, with its undo                                                                                          |
| Case 2, path B, on a copy of argo                             | Every step, with the Hub address answering nothing                                                                                         |
| Both, with a person's owner file                              | Read-only, reported, file unchanged byte for byte                                                                                          |
| Case 2 with a broken `hub` block                              | The Node starts                                                                                                                            |
| Case 2, a loop that throws or hangs at start                  | The upgrade refuses the Node                                                                                                               |
| `hubSyncEnabled` true and false, each with and without a Node | A registered Node is always checked                                                                                                        |
| Both, down to 0.80.0 again                                    | 0.80.0 reads the same files, the new health file included, and finds its Hub settings. It may call the Node not ready until it replaces it |
| Both, saved events                                            | All read, and the count is the same before and after                                                                                       |

With the removal release, the test server must get zero requests in every test.

The same cases also run as automatic tests with small made-up files, so they do not depend on the copies. No test today covers a token that stays after `config.json` goes.
