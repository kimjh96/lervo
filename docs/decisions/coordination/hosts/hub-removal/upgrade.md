# Hub removal: upgrade from 0.80.0

Status: `proposed`
As of: 2026-12-02, checked against `main` at `e6b82403c`
Part of: [Hub removal](../hub-removal.md). It explains the decision, undo, and proof codes.

Two projects on the Mac still use the Hub. They need different steps.

|                        | lervo                   | argo                            |
| ---------------------- | ----------------------- | ------------------------------- |
| Uses the Hub lease     | Yes                     | Yes                             |
| Registered Node        | No                      | Yes                             |
| Event format           | 21                      | 20, held                        |
| Can detach with 0.80.0 | Yes, read from the code | No. It needs `node remove` (D1) |

These facts are from Sena on #921 ([list](https://github.com/kimjh96/lervo/pull/921#issuecomment-7338934477), [correction](https://github.com/kimjh96/lervo/pull/921#issuecomment-7339018775)). Reaching format 21 did not move lervo off the Hub.

**The Hub may stop only when all of these are true:**

1. lervo and argo both report `standalone`, each after one full cycle.
2. No other checkout on this Mac is in Hub mode. There are six `nodes/prj_*/config.json`, so all six projects are checked, not only these two.
3. No project on this Mac has a `config.json` or a `hub-sync.token` left in place.

## Case 1: lervo, Hub mode without a Node

### The trap

`knowledge-host-hub-candidates.ts` looks for a project's own settings in this order:

1. `nodes/<projectId>/config.json`.
2. If that is gone, `secrets/hub-sync.token`. It pairs the token with the Hub address of **any other checkout** on this Mac in Hub mode.

| What is moved                                             | What 0.80.0 does                                                              |
| --------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Both files                                                | Becomes `standalone`                                                          |
| Only `config.json`, while argo is in Hub mode             | **Stays on the Hub**, through argo's address                                  |
| Only `config.json`, when no other checkout is in Hub mode | Becomes `standalone`. A leftover token could still return it to the Hub later |
| Only the token                                            | Read-only. It keeps its Hub settings and cannot connect                       |

This is read from the code and not yet tried. **So the procedure moves both files together.** Then it does not matter whether lervo or argo goes first. If `config.json` names a token somewhere else, that token is backed up and moved too.

### Path A: detach before the Hub stops

| Step | Expected                                                                                                  | Who   |
| ---- | --------------------------------------------------------------------------------------------------------- | ----- |
| 1    | Check who wrote `convergence-owner-host.json`. If a person did, stop: the upgrade will not change it (D4) | Sena  |
| 2    | Back up `config.json`, the token, the owner file and its derivation file. Check the backup                | Sena  |
| 3    | Move `config.json` and the token away, together                                                           | Sena  |
| 4    | Run `lervo upgrade --apply`                                                                               | Sena  |
| 5    | Owner is `standalone`, and publication is `configured`, or `unavailable` with a cause                     | Check |
| 6    | One full cycle passes as the `standalone` owner                                                           | Check |
| 7    | The Hub gets no more requests from lervo                                                                  | Check |

**Undo:** put both files back and run `lervo upgrade`. Lervo tries the Hub, and returns to Hub mode if it answers.

### Path B: the Hub is already gone

| Step | Expected                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------- |
| 1    | 0.80.0 keeps Hub mode. When the lease ends, lervo's knowledge work is read-only and says why. Nothing crashes |
| 2    | The removal release ignores both files. The owner becomes `standalone` at the first check                     |
| 3    | The cycle resumes. Old files are reported once and left in place                                              |

## Case 2: argo, Hub mode with a Node

Facts from Sena on #921: argo is held at format 20, and both followers are pinned to v0.79.0. Its Node runs an older runtime and is registered to `hub:wsl-primary`. Its knowledge runs inside that Node.

**Path A: detach first. Recommended, and needed before the Hub stops.**

| Step | Expected                                                                                                                                    | Who   |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 1    | Install the release with `node remove`. Nothing changes in argo while it is held                                                            | Sena  |
| 2    | `node remove` for argo. The Mac's knowledge service sees argo as its own                                                                    | Sena  |
| 3    | Back up and move argo's `config.json` and token away, together                                                                              | Sena  |
| 4    | Release the hold and run `lervo upgrade`                                                                                                    | Sena  |
| 5    | Owner becomes `standalone`, with publication `configured`, or `unavailable` with a cause. Up to one lease time of 30 minutes can pass first | Check |
| 6    | Format rises to 21. With no Node, the only reader is the CLI                                                                                | Check |
| 7    | One full knowledge cycle passes. `pli_6e00d129` may block this                                                                              | Check |

**Path B: the Hub is already gone, and the Node is still registered.** This is the case the removal release must survive. Steps 1 and 2 are read from the code, not yet tried.

| Step | Expected                                                                                         |
| ---- | ------------------------------------------------------------------------------------------------ |
| 1    | The old Node keeps running. It reports `hub_unavailable` and retries. It does not stop by itself |
| 2    | With 0.80.0, a format raise stays blocked by `reader_inventory_hub_unavailable`                  |
| 3    | The removal release updates the Node. The Node warns, starts and becomes `ready`                 |
| 4    | The owner becomes `standalone`                                                                   |
| 5    | Format rises to 21. Readers are the CLI and the Node                                             |

## How we prove it

Never on the real lervo or argo. Sena makes one copy of each, the way Sena did for axli on #921: its own home, a clone without a remote, and no network. The copies hold made-up tokens. A test server on the same machine stands in for the Hub.

| Test                                                | Must show                                                  |
| --------------------------------------------------- | ---------------------------------------------------------- |
| Case 1 on a copy of lervo                           | Every step, with 0.80.0 and again with the removal release |
| Case 1, moving only `config.json`, argo in Hub mode | 0.80.0 stays in Hub mode. This proves the trap is real     |
| Case 1, moving only the token                       | 0.80.0 is read-only, and stays in Hub mode                 |
| Case 2, path A, on a copy of argo                   | Every step, and `restore` brings the Node back             |
| Case 2, path B, on a copy of argo                   | Every step, with the Hub address answering nothing         |
| Both, with a person's owner file                    | Read-only, reported, file unchanged byte for byte          |
| Case 2 with a broken `hub` block                    | The Node starts                                            |
| Both, down to 0.80.0 again                          | 0.80.0 reads the same files and finds its Hub settings     |
| Both, saved events                                  | All read, and the count is the same before and after       |

With the removal release, the test server must get zero requests in every test.

The same cases also run as automatic tests with small made-up files, so they do not depend on the copies. No test today covers a token that stays after `config.json` goes.
