# Hub removal: related work

Status: `proposed`
As of: 2026-12-02
Part of: [Hub removal](../hub-removal.md). It explains the decisions named here, such as D7.

## Open pull requests that overlap

Checked by file name on 2026-12-02. The removal starts from a fresh `main` after these merge.

| Pull request                                                           | Shared files                                                                                                                                                                 |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #958                                                                   | `operating-attention-ownership.ts` and its test, `application-contract/src/operating-attention.ts`, `report-contract.md`, `code-convention-reviews.json`, `messages.en.json` |
| #907                                                                   | The same, without `messages.en.json`                                                                                                                                         |
| #957                                                                   | `pnpm-lock.yaml` only                                                                                                                                                        |
| #967                                                                   | `messages.en.json`                                                                                                                                                           |
| #968                                                                   | `code-quality-and-commit-ci.md`                                                                                                                                              |
| #951, #952, #953, #954, #955, #956, #959, #960, #962, #963, #964, #965 | None found                                                                                                                                                                   |

## Plan items

None was closed.

| Item                                                                   | What to do                                | Why                                                   |
| ---------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------------- |
| `pli_4f6e7c93` remove Hub, Worker and WSL support                      | Keep open after the removal               | WSL copy support stays (D7)                           |
| `pli_e22ab9b5` no command removes a Node                               | Close once argo is detached               | It also accepts a reviewed procedure tested on a copy |
| `pli_5aa35704` withdraw a candidate across Hub hosts                   | Cancel when the removal merges            | No exchange is left                                   |
| `pli_22a76940` Hub writer, replicas, heartbeat                         | Cancel now. Noel owns it                  | ADR-0694 removed that rollout step                    |
| `pli_901c2ce7` prefer WSL for the lease                                | Cancel now                                | Its owner rule was replaced by `rule_b55c6d92`        |
| `pli_161a69e2` Hub import leaves a branch binding behind               | Cancel when the removal merges            | The import goes                                       |
| `pli_c08c0f24`, `pli_0d3103f1`, `pli_ffe3d2d0` deploy or check the Hub | Cancel when the Hub stops. Sena owns them | No Hub is left to deploy                              |
| `pli_0746960b` footer mockup with "Hub disconnect"                     | Drop that part only                       | Nothing is left to report                             |
| `pli_f94548f0` replica service on the Mac                              | Not here. Sena's                          | Not Hub code (D7)                                     |
