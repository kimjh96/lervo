# Cross-host ownership

[ADR-0466](../../../../decisions/coordination/sync/0466-coordinate-cross-host-knowledge-convergence-with-a-hub-owner-lease.md) gives each repository identity exactly one convergence owner at a time, across every host that runs a resident or a CLI worker for it. This page defines the configuration, timing, private state, and the replica procedure.

## Since ADR-0694

[ADR-0694](../../../../decisions/coordination/hosts/0694-retire-the-hub-and-work-on-one-mac.md) retired the Hub, so its lease is gone and every host is `standalone`:

- Derivation writes `standalone` for every configuration Lervo owns. One it wrote in Hub mode before turns `standalone` at the first reconciliation and keeps its `hostId` and publication setting. Old derivation markers with a Hub source are rewritten with source `none`.
- A configuration a person wrote is never rewritten. If it still names a Hub, the owner check records `role: unverifiable` with reason `convergence_owner_hub_retired`, and the host stays read-only until the file is removed or changed. Its attention names that file and asks the user.
- No Hub request is made: no lease, probe, host record, definition or candidate exchange, and no Hub change wait. Fences and states written before still read; their Hub causes are answered with one "Hub retired" advice.
- A standalone owner yields for one lease lifetime after it sees another host's knowledge commit, as before.

The Hub sections below are history.

## Host configuration

`.lervo/state/knowledge/convergence-owner-host.json` is host-local, mode `0600`, at most 4 KiB, and never tracked or replicated:

```json
{
  "schemaVersion": 1,
  "hostId": "hst_<32 lowercase hex>",
  "hostLabel": "mac",
  "coordination": {
    "mode": "hub",
    "hub": {
      "baseUrl": "https://hub.example/",
      "bearerTokenFile": "/absolute/owner-only/token",
      "destinationId": "hub:primary",
      "hubIdentityHash": "sha256:<64 hex>"
    }
  }
}
```

- `hostLabel` matches `^[a-z0-9][a-z0-9-]{0,31}$`. It names the host to operators only.
- `coordination` is either `{ "mode": "standalone" }` or the Hub form above. The Hub principal behind the token needs `workspace.read` and `workspace.coordinate`, or since ADR-0469 `sync.write`, for the project at `destinationId`. Every host of one repository must use the same Hub and `destinationId`.
- `publication` is the setting of the knowledge publication that [ADR-0708](../../../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) retired. A file that still carries it parses, and the key is never acted on; it still counts in the derivation marker's hash, so the file stays Lervo-owned, and the next configuration Lervo derives leaves it out.
- A missing file is created as `standalone` with label `local` and a random `hostId` on the first observation. An invalid file yields `unverifiable / convergence_owner_host_invalid`; it never falls back to standalone.
- Under [ADR-0469](../../../../decisions/coordination/sync/0469-keep-background-knowledge-continuous-on-every-host.md), each resident derives this file from the Hub coordinates the host already uses for sync when Lervo owns it: absent, the legacy `standalone`/`local` default, or a file Lervo wrote. Hand-written files are never changed. See [fleet continuity](continuity.md#owner-host-derivation).

The CLI worker (`lervo knowledge worker --watch|--once`) and the Node resident child both compose the owner with the Hub HTTP client from `@lervo/sync`. Library callers that pass no owner keep the legacy single-host behavior.

## Timing

| Quantity                     | Value                                                             |
| ---------------------------- | ----------------------------------------------------------------- |
| Lease lifetime (Hub clock)   | 30 minutes                                                        |
| Owner heartbeat              | every 10 minutes; renews once a third of the lifetime has elapsed |
| Local validity               | request start + Hub-measured remaining lifetime − 60 seconds      |
| Waiting host wake            | holder's Hub expiry + 5 seconds, through `earliestAvailableAt`    |
| Yield after `owner release`  | 30 minutes                                                        |
| Standalone contention window | foreign knowledge commits newer than 30 minutes                   |

A resident observes ownership once per cycle (full or skipped) and in the owner heartbeat. One Hub request happens per observation at most, and none while a held lease is younger than its renewal point. ADR-0461 cadence (1 to 15 minutes) therefore bounds Hub traffic.

## Private fence

`.lervo/state/knowledge/convergence-owner.json` holds `{ schemaVersion: 1, verdict, recordedHolderKey }`. The verdict records `role`, `reason`, `mode`, `hostHash`, `hostLabel`, `holder` (`hostHash`, `label`, `generation`, `expiresAt`), `validUntil`, `wakeAt`, `grantedAt`, `yieldUntil`, and `observedAt`. A verdict built from a failed Hub request also records `failureCode` and `httpStatus`, such as `hub_forbidden` and `403`. Older fences without these fields stay valid. The fence is written atomically with mode `0600` before an observation returns.

- Commit authority: knowledge-output and freshness commits proceed only when the fence says `owner` and `validUntil` is in the future. A checkout with neither the host file nor the fence keeps legacy behavior. A host file without a fence refuses.
- Privacy: the fence holds hashes, labels, and timestamps; no Hub address or token path.
- Failure meaning: a missing or invalid fence on a configured host refuses commits until the next observation rewrites it.

## Hub failure causes

The Hub client attaches one cause to every failed lease request. The fence keeps only the code and the HTTP status; no error message, URL, token, or token path. `owner status` and the `knowledge_convergence_owner` attention item show both, with this remediation:

| `failureCode`               | Meaning                                                    | Remediation                                                                                                                                                                                  |
| --------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hub_unauthorized`          | 401: the Hub did not accept the token                      | Replace the token in `bearerTokenFile` with a current credential for the project                                                                                                             |
| `hub_forbidden`             | 403: the principal lacks the project scope or a permission | Add the project ID at `destinationId` to the token principal's projects, with `sync.write` (ADR-0469) or `workspace.read` and `workspace.coordinate`; the client cannot see the principal ID |
| `hub_unreachable`           | No answer, a timeout, or a 5xx status                      | Check that `baseUrl` is reachable and the Hub is running                                                                                                                                     |
| `hub_identity_mismatch`     | The answer lacked the configured Hub identity              | Compare `hubIdentityHash` with the Hub's identity                                                                                                                                            |
| `hub_response_invalid`      | An unexpected status, content type, or body                | Check that the Hub runs a version with the owner lease                                                                                                                                       |
| `hub_configuration_invalid` | The coordinates or token cannot form a request             | Fix `baseUrl`, `destinationId`, `hubIdentityHash`, or the token                                                                                                                              |
| `token_file_unreadable`     | The token file could not be read safely                    | Make `bearerTokenFile` an owner-only (`0600`) regular file                                                                                                                                   |
| `hub_request_failed`        | A failure the client did not classify                      | Inspect the Hub configuration and reachability                                                                                                                                               |

A verdict built from a Hub answer, or from a held lease that needed no request, records no cause. A fence written before these fields existed reads as "no recorded cause".

## Resident behavior

The ownership role, holder, and generation are folded into the ADR-0461 fingerprint. A non-owner ignores due deliveries in the skip decision, because only the owner may claim them. Non-owner health:

| Role            | Health state | Reason                                                                                                       |
| --------------- | ------------ | ------------------------------------------------------------------------------------------------------------ |
| `waiting_owner` | `waiting`    | `waiting_owner:<holder label>`                                                                               |
| `ineligible`    | `waiting`    | `knowledge_authority_unavailable` or `provider_not_admitted`                                                 |
| `yielding`      | `waiting`    | `convergence_owner_released`                                                                                 |
| `unverifiable`  | `attention`  | `convergence_owner_unverifiable`, `convergence_owner_host_invalid`, or `convergence_owner_transport_missing` |
| `contended`     | `attention`  | `convergence_owner_contended`                                                                                |

A host is `ineligible` without an active delegation for its provider, as before, and also while its latest provider admission, recorded in `.lervo/state/knowledge/provider-clis.json` within the last hour, admitted none of the providers the delegation allows, as when its provider CLI is logged out. An owner that becomes ineligible releases its lease, records the change with reason `delegation`, and a peer that can do the work claims it. After that hour the record may be stale, so the host contends again; a claim that fails the same way records a fresh admission and yields once more.

The verdict names which cause applies. Without a usable delegation, its reason is `knowledge_authority_unavailable` and `wakeAt` is null, because only a delegation change restores eligibility. With a usable delegation but no admitted provider, its reason is `provider_not_admitted` and `wakeAt` is the moment the admission record turns one hour old. The resident wakes then like a non-owner waiting for a lease expiry, observes ownership again, and contends. Without that wake, a host whose provider was logged back in stayed `ineligible` until an unrelated change woke it, and every upgrade stage that needs the commit grant reported the stale verdict as `knowledge_authority_unavailable` although its delegation was active.

A non-owner cycle returns `{ status: "waiting_owner", owner, convergence }`. `convergence` is the read-only debt status. `lervo knowledge convergence status` adds the fence verdict as `owner`. `lervo knowledge convergence owner status` prints the host hash, label, mode, and verdict without contacting the Hub, and never prints the Hub address or token path. For an `unverifiable` or `contended` verdict it adds `remediation`, the exact next step for the recorded cause. For `hub_forbidden`, it names `workspace.read`, `workspace.coordinate`, the project ID, and the Hub destination to grant to the token's principal. The client cannot see the principal ID, so the instruction names the token instead. `lervo knowledge convergence owner release` releases a held Hub lease and yields. The non-owner cycle is in `packages/repository-knowledge-runtime/src/non-owner-cycle.ts`.

## Publication

[ADR-0708](../../../../decisions/knowledge/store/0708-remove-pre-store-knowledge-code-and-keep-only-the-one-way-move.md) retired knowledge publication: the `lervo/knowledge-outputs` pull request, its checks and merge holds, its repair, and base catch-up. The resident publishes nothing, and `lervo knowledge convergence owner` has no `publish` action; its `acknowledge` action now only ends the notice of a base branch move (ADR-0704). Lervo knowledge lives in the Lervo store ([ADR-0687](../../../../decisions/knowledge/store/0687-keep-lervo-knowledge-in-the-lervo-store-not-the-repository.md)), and the move of a repository that has not moved yet reads its open publication pull requests once and closes them ([migration](../../../../specifications/knowledge/knowledge-store/migration.md#phases)).

## Replica coordination

Owner commits carry `Lervo-Convergence-Host: <hostHash>` and reach the other checkout through the replica coordinator. Host configuration, fence, and event stores sit under paths that capture excludes (`.lervo/state`, `.lervo/data`). Different owner state on each side therefore never makes snapshots differ. Capture also excludes an untracked `.lervo/knowledge/convergence-delegation.json`. A delegation that `HEAD` tracks replicates with its worktree bytes, so the follower receives the owner's exact renewal ([ADR-0478](../../../../decisions/coordination/sync/0478-renew-each-delegation-with-one-writer.md)).

To add a repository whose two checkouts both run residents:

1. Configure both hosts in `hub` mode against the same Hub and destination. Then confirm `lervo knowledge convergence owner status --json` shows one `owner` and one `waiting_owner` that names the other label.
2. Bring both checkouts to one commit on the same branch with clean tracked trees. Move commits with `git bundle` and fast-forward only, after `git cherry` shows that no unique commit would be lost.
3. Compare `node <node-runtime bin.js> repository-replica snapshot --root <root>` on both hosts; the `snapshotHash` values must be equal.
4. Remove any stale entry for the replica ID from the coordinator state file, add the repository with `conflictPolicy: "hold"`, and restart the coordinator. The first cycle must report `current`.
5. After the next owner commit, confirm both `HEAD`s are equal and that `git log --author=knowledge@lervo.invalid` shows the same trailer host on both.

A divergence still records `repository.replica.diverged` once per identity under ADR-0456; under ADR-0561 the coordinator then saves the losing side to a backup branch and prefers the configured side, where `hold` prefers the local side. Before any history moves, every cycle drops superseded knowledge commits on both checkouts; see [knowledge supersession](knowledge-supersession.md).
