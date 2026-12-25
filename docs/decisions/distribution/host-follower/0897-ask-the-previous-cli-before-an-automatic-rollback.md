# ADR-0897: Ask the previous CLI before an automatic rollback

Status: `proposed`
Decision date: 2026-12-23
Amends: [ADR-0575](../0575-follow-published-releases-on-every-host.md) (a host failure no longer always rolls the follower's release back)
Related: [ADR-0759](../0759-converge-the-event-writer-target-on-the-newest-schema-its-release-reads.md) (a release selects the newest event schema it reads), [ADR-0571](../0571-install-the-verified-cli-on-each-host-and-roll-back-by-activation-id.md) (the rollback), [host release follower contract](../../../distribution/host-release-follower.md), pli_60514264

## Context

A release can raise the event schema that a repository's writer selects. The new core selects it when it starts in the repository, before it writes any event of that schema. An older CLI that does not read the schema then refuses the repository with `event_writer_schema_newer`.

The follower rolls its own release back when a repository upgrade meets a host failure. It did not check whether the CLI it restores still reads the repositories. If one repository already selected the newer schema and a later one failed, the rollback would leave a CLI that refuses the first repository. The host would be worse off than with the failed release.

This was found by reading `host-follow-settlement.ts` in the review of #2085. It has not happened on a host. That review confirmed the refusal itself: the installed 0.105.4 refuses a store that selects event schema 31.

## Decision

Before an automatic rollback changes a link, the follower asks the CLI it would restore whether it reads every registered repository. It runs `event-contract status --root <repository> --json` from that install, one repository at a time.

| Answer                                      | Meaning                                                       |
| ------------------------------------------- | ------------------------------------------------------------- |
| Exit 0 with a selected event schema version | The repository is readable.                                   |
| Exit 1 with `not_initialized`               | The repository has no Lervo store, so nothing is left unread. |
| Exit 1 with another code                    | The previous CLI refuses the repository.                      |
| Anything else, or no answer in 60 seconds   | The question was not answered.                                |

If every repository is readable or has no store, the rollback runs as before. Otherwise the follower holds it:

- The failed release stays active, and its tag stays failed.
- The failed tag records `rollbackHold`: a code and the repositories with the previous CLI's own refusal code.
- The intent ends, so the follower can install a later release that fixes the failure.
- `--follow --status` shows an attention line that names the repositories and the next step while that release is active. The command it prints names the repository the follower installs from, so only the release tag is left to fill in.

A question without an answer holds the rollback too, under its own code. Lervo does not treat a check it could not finish as passed.

Asking the install itself avoids a table of which release reads which schema. Such a table would be a second copy of what each release already knows.

A stop request during the check keeps the intent, and the next start asks again.

`lervo host upgrade --rollback` is unchanged. The person who runs it chooses the CLI.

## Failure meaning and privacy

- Outcome `rollback_held`: the release failed on this host and was not rolled back. A `--once` run exits 1.
- `host_follow_rollback_unreadable`: the previous CLI refused at least one repository.
- `host_follow_rollback_unverified`: no repository was refused, but at least one question was not answered.

The follower state gains repository paths and refusal codes, which it already holds for other failures. It stores no output of the previous CLI. No runtime event is added.

## Consequences

- The follower runs the CLI it started with until a release proves itself. The check therefore protects upgrades that start from a release that contains it, not the upgrade that installs it. Until then, a release that raises the event schema is installed by hand with the follower paused.
- A repository whose coordinate is damaged for both CLIs also holds the rollback, although the rollback would not make it worse. The refusal code in the status shows this, and a rollback by hand stays possible.
- The check covers the event schema a repository selects. Another record format that an older CLI cannot read is covered only if `event-contract status` refuses it.
- The answers are read once, before the links change. A repository that selects a newer schema after it answered is still rolled back. The window is the rest of the check and the link switch.
- When the repository registry cannot be read, nothing is asked and nothing is rolled back. The cycle fails with that error, the intent and the failed tag stay, and the next cycle asks again. Until one succeeds, the status keeps the outcome of the cycle before.
- The cost is one short command for each registered repository, and only when a release failed.

## Verification

- `host-follow-rollback-hold.test.ts`: a readable repository and one without a store roll back as before; a refusal of only the first or only the last repository, and a missing answer, keep the new release under their own codes; a later release installs after a hold; a stop request reaches the question and keeps the intent.
- `host-follow-command.test.ts`: the status names the hold only while the failed release is active; a held rollback ends a `--once` run with exit 1; the command the status prints, with only the tag filled in, installs the next release.
- `host-repository-read-probe.test.ts`: the answers of this CLI for a readable repository, a repository that selects a newer schema, and a folder without a store, and the failures to answer, a timeout included.
- Installed: unknown until a release that contains this check meets a host failure.
