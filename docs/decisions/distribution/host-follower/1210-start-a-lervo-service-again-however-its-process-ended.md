# ADR-1210: Start a Lervo service again however its process ended

Status: `accepted`
Decision date: 2027-01-01
Amends: [ADR-0575](../0575-follow-published-releases-on-every-host.md) (the service restarts every exit, not only a failed one), [ADR-0511](../../operations/services/0511-tell-a-loaded-launchd-job-from-a-running-one.md) (a clean exit no longer leaves a job loaded and not running)
Related: [ADR-0470](../../operations/services/0470-admit-every-knowledge-resident-and-run-one-host-resident-service.md) (the knowledge host service), [ADR-0677](../../execution/providers/hooks/0677-serve-concurrent-hooks-in-context-server-lanes.md) (the context server the follower keeps running)
Work record: `pli_6ed8cbcdb3afb00d5755de8c`

## Context

On 2027-01-01T08:11:24Z a `pkill` of another project on the owner's Mac matched far more than it meant to and sent SIGTERM to Lervo's processes. Two services did not come back:

- **The knowledge host** (`com.lervo.knowledge.host`) wrote nothing for 29 minutes, from 08:11:42Z to 08:40:20Z, until an agent noticed it and started it by hand. No document was checked and no knowledge was kept up meanwhile.
- **The host follower** (`com.lervo.host.follow`) was off until 08:51Z, 40 minutes. No release would have been installed. The context server that it keeps running was gone too, so every hook built its answer in its own process.

`launchctl print` said `not running` and `last exit code = 0` for both. Each runtime ends with 0 on SIGTERM, whoever sent it. Their launchd definition had `KeepAlive` with `SuccessfulExit` false, which starts only a failed process again. systemd units had `Restart=on-failure`, which has the same gap. ADR-0511 records the same end of a repository Node on 2026-10-12.

An exit code cannot tell a stop that was wanted from one that was not. The service manager can, because who wants a service off tells the manager.

## Decision

Every Lervo service is started again however its process ended. `scripts/distribution/render-runtime-service.mjs` writes `KeepAlive` as `true` for launchd and `Restart=always` for systemd. The 5 seconds between two starts stay.

Nothing in Lervo stops a service by its exit code. An upgrade, a removal, and the undoing of a failed install use `launchctl bootout`, or `systemctl --user stop` and `disable --now` (`scripts/distribution/lib/runtime-service-management.mjs`). Both managers leave such a service off. The owner turns one off in the same way.

The follower still exits with 75 after a handover (`apps/cli/src/host-follow-loop.ts`). The code now says why it ended and no longer decides whether it starts again.

### When one is off all the same

A service can still be off: someone took it out of the manager, or it ends each time it starts. Lervo then tells one agent, in a section of its prompt that starts with the code `service_not_running`.

- `apps/cli/src/stopped-services.ts` looks at each prompt whether an installed service has a live process. It reads files and asks no service manager. What does not read is unknown and is not called off. While `lervo host upgrade` holds its lock (`apps/cli/src/host-process-lock.ts`) it says nothing.
- `apps/cli/src/stopped-service-notice.ts` decides who is told. A service has to be off for five minutes. The agent whose prompt comes next is told what does not work meanwhile, since when, and the command that starts it. No other agent of any project is told for an hour, then for two, then four, up to a day, so a service that someone turned off on purpose does not come up at each prompt. One that runs again is forgotten.
- `apps/cli/src/terminal-stopped-service.ts` makes it a part of the prompt. A session of no agent is not told. A look that fails or is late says nothing, and the next prompt looks again.

The state is `stopped-services.json` in the Lervo user state directory, readable by the owner only: per service its name, when it was first seen off, how many agents were told, and until when no other is. It holds at most two entries.

## Alternatives rejected

- **Open a work record for an agent.** The record would need a project and an agent of it, and the services belong to the computer. An agent's prompt comes anyway.
- **Tell every agent.** The health line did: it said `resident_not_running` to all of them, and nobody took it up.
- **End with another code than 0 on SIGTERM.** Each runtime would have to do so, one that forgets is off without a word, and a wanted stop would read as a failure in the log.
- **Have one service watch the other.** One signal ended both.

## Limits

- An installed service takes the new definition when it is installed again. `lervo upgrade` does that for the knowledge host and for repository Nodes. The follower cannot replace its own definition: `lervo host upgrade --follow --status` says `definition_outdated` until someone runs `lervo host upgrade --follow --service install --apply`.
- Nobody is told while no agent gets a prompt.
- A process number that another program took after a killed follower left its lock reads as a running follower.
- An installed `lervo upgrade` in one repository stops the knowledge host without the host's lock. It is back within minutes, which the five minutes cover.

## Verification

- `scripts/distribution/test/runtime-service-render.test.mjs`: both definitions, for the knowledge host, a Node, and the follower.
- `apps/cli/test/stopped-services.test.ts`: what counts as off, one agent of three that ask at once, the growing time, a text that was never shown, and a service that runs again. 11 faults were planted in this code, one at a time, and each was caught.
- **On launchd itself,** macOS, 2027-01-01: two trial jobs whose process ends with 0 on SIGTERM, one with each setting. 8 seconds after the signal the old one was `not running` with one run, and the new one `running` with two. 7 seconds after `bootout` neither was there.
- **Not tried:** systemd, and an installed build.
