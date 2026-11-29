# ADR-0685: Name residents that run an older CLI

Status: `accepted`
Decision date: 2026-11-30
Related: [ADR-0571](0571-install-the-verified-cli-on-each-host-and-roll-back-by-activation-id.md), [ADR-0573](0573-restart-a-replica-coordinator-that-runs-a-superseded-runtime.md), [ADR-0575](0575-follow-published-releases-on-every-host.md), [issue #767](https://github.com/kimjh96/lervo/issues/767)

## Context

On 2026-11-29, `lervo application serve` (pid 82551) and `lervo-session-host serve` (pid 82550) started at 10:33Z. The 0.73.0 CLI was installed at 11:13Z, and 0.74.0 after it. Both processes kept running the code they loaded at 10:33Z. Owner turns were not recorded, so the consecutive-send limit never cleared.

Node never reloads a running program. The command line of such a process names only the `~/.local/bin/lervo` link, which now points at the new install. The install a process actually loaded showed up only in its open files (`lsof -p <pid>`), which the fleet deployment procedure checked by hand. Nothing in `lervo upgrade` or attention named such a process.

ADR-0573 solved this for the replica coordinator, which runs a content-addressed Node runtime: the payload records the runtime it loaded. CLI residents run from an install directory and wrote no such record.

## Decision

### Each CLI resident records what it loaded

When it starts, each long-lived CLI command writes `<user state>/cli-residents/<pid>.json`. The user state directory is the one that holds `repositories.json`, so `LERVO_USER_STATE_DIRECTORY` moves it too. The record is:

| Field              | Meaning                                                                            |
| ------------------ | ---------------------------------------------------------------------------------- |
| `schemaVersion`    | `1`                                                                                |
| `resident`         | `application_serve`, `knowledge_worker`, `knowledge_host_worker`, or `host_follow` |
| `processId`        | The pid. It must equal the file name.                                              |
| `processIdentity`  | The process birth identity from `@lervo/node-work-admission`, as in ADR-0573       |
| `cliVersion`       | The `@lervo/cli` package version the process runs                                  |
| `installDirectory` | The physical package root it loaded                                                |
| `startedAt`        | When it wrote the record                                                           |

These commands write one: `lervo application serve --stdio`, `lervo knowledge worker --watch`, `lervo knowledge worker --watch --host`, and the `lervo host upgrade --follow` service loop. The resident removes its record when it ends.

A process that does not run from a built `dist/bin.js`, such as a source test, writes nothing. So does a process whose own birth identity cannot be observed. Recording never stops a resident from starting: any failure leaves it unrecorded.

The directory and files are private (`0700` and `0600`). The resident writes with an exclusive create. Before writing, it removes records whose process is absent or whose pid now has another birth identity. It keeps at most 64 live records. A resident that finds 64 starts unrecorded. An inspection refuses a directory that is a link or holds more than 256 entries, and reads at most 4 KiB per record.

### Attention and upgrade compare records with the installed CLI

The installed version is the version of the install the `lervo` link names (ADR-0571). On a host without that link, it is the install `current` names (ADR-0488). A new `lervo` command runs that version.

A record counts only while its process is alive and its birth identity matches. That makes a reused pid harmless. A live resident whose `cliVersion` differs from the installed version is stale. A newer resident after a rollback is stale too, because it also runs code the owner did not select.

`lervo application attention` reports one `cli_resident_stale` item per stale resident. The item carries `resident`, `processId`, `runningVersion`, `installedVersion`, `since`, and `ageSeconds`. It is `action_required`, `actionOwner: user`, and `requiresUserAction: true`, with consequence `owner_process`. It never blocks. Its instruction names the restart for that resident and says that Lervo never stops it.

`lervo upgrade` adds `cliResidents` to its plan and its receipt, in JSON and in text. That field holds the same observation, and the text names each stale resident with both versions. The field is outside the plan. A resident that starts or ends never changes the plan ID.

### Lervo reports and never restarts

These residents host the owner's work. `application serve` hosts the room and the agents' turns, and the knowledge services run background maintenance. `application serve` runs under the ADE's session host, which keeps running after the app quits, so restarting the app alone leaves it on the old build. A restart at the wrong moment stops the working agents' turns. Only the owner chooses when. No agent stops a Lervo-run process. The ADE's drain-and-swap of its own resident is separate work (issue #767).

## Events, state, privacy, and failure meaning

- No canonical event is added.
- New host state: `cli-residents/<pid>.json` in the user state directory, with the fields above. It holds no prompt, conversation, repository path, or command argument. The only path is the install directory, which already appears in the host upgrade journal. Records never leave the host.
- New attention item `cli_resident_stale`. Its meaning: this live process loaded another CLI version than the installed one, and it keeps that code until it restarts. It does not mean the process is broken.
- New upgrade output field `cliResidents`: `{ status: "observed", installedVersion, stale, unknownCount }`, or `{ status: "unavailable" }` when the directory could not be read.
- A missing record means that Lervo does not know the resident, never that it is current. An unreadable record of a live pid, or a process whose birth identity cannot be read now, counts in `unknownCount`. When the installed version cannot be read, no resident is judged, and every live record counts as unknown. An unavailable observation adds no attention item, and `lervo upgrade` reports it as unknown.

## Compatibility

Residents started by a CLI before this decision wrote no record, and no inspection can see them. They become visible after their first restart onto a CLI that has this decision. Until every resident has restarted once, the fleet deployment check with `lsof` stays in place.

`lervo-session-host` is a native ADE program, not a CLI process. It writes no record. The terminal context server runs the verified hook runtime under its own supervisor, which restarts it when the runtime changes. Node runtime payloads keep their ADR-0573 bindings.

## Verification

Focused tests show these results. A live resident on another version gets one item and one upgrade line with both versions. A resident that ended, or a reused pid, gets none. Unreadable records and unobservable processes count as unknown, and an unknown installed version judges no resident. A linked directory is unavailable. A record holds exactly the fields above with modes `0600` and `0700`, is removed when its resident ends, and is pruned once its process is gone. A full directory leaves a new resident unrecorded. A resident whose record cannot be written still runs. The upgrade plan ID does not change with the residents.
