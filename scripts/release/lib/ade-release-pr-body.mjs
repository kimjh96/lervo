import { keepUnmanagedBody } from "./release-pr-body.mjs";

const managedStart = "<!-- lervo:begin block=ade_release_pr_body schema=1 -->";
const managedEnd = "<!-- lervo:end block=ade_release_pr_body -->";

/**
 * The body of the bot's ADE release pull request (ADR-0803). It names the prepared version and the
 * way the release is tagged before it merges (ADR-0788); on an existing pull request only the
 * managed block changes.
 */
export function renderAdeReleasePrBody({
  repository,
  sourceRevision,
  releaseRevision,
  version,
  runId,
  existingBody,
}) {
  if (
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository) ||
    ![sourceRevision, releaseRevision].every((value) => /^[a-f0-9]{40}$/u.test(value)) ||
    !/^\d+\.\d+\.\d+$/u.test(version) ||
    !/^\d+$/u.test(String(runId))
  )
    throw new Error("ade_release_pr_coordinates_invalid");
  const generated = `## Summary

${managedStart}

Prepare ADE \`${version}\` and its release notes from every ADE intent pending on main at \`${sourceRevision}\`, as commit \`${releaseRevision}\`.

## Scope and authority

The checked diff against \`${sourceRevision}\` contains only the ADE version files, the current ADE release notes, and the consumed ADE intents. Preparation grants no tag or publication authority: the tag \`ade-v${version}\` names this head only through the pinned dispatch below. The workflow cannot attest that an agent read \`AGENTS.md\`.

## Contract and architecture

Version-bound files retain their existing owner, \`pnpm release:ade:prepare\`. N/A: The allowed diff contains no source module requiring a split.

## Release impact

ADE \`${version}\` from the consumed ADE intents. No CLI release subject changes, so no CLI release matrix runs. Tag before merging, once the review approves head \`${releaseRevision}\`: \`gh workflow run ade-release.yml --ref main -f pull_request=<this pull request> -f head=${releaseRevision}\`, wait for that run to tag \`ade-v${version}\`, then \`node scripts/quality/landing.mjs land --pull-request <this pull request> --head ${releaseRevision} --review <the record that approved it>\` (ADR-1221).

## Verification

The ADE release check and the changed-path check passed in [preparation run ${runId}](https://github.com/${repository}/actions/runs/${runId}). Full Code quality is pending in the dispatched run for [exact candidate ${releaseRevision}](https://github.com/${repository}/commit/${releaseRevision}/checks); the pinned tag requires its \`CI verification (lervo-ci-v1)\` check to pass. Source-main CI does not establish candidate success.

## ADE review

N/A: release preparation changes versions and generated release notes, no file under \`apps/ade/src\` or the design system packages. The merged changes it releases carried their own ADE review.

## Knowledge and documentation

The generated current ADE release notes are the documentation changed here. N/A: Generated-only release aggregation changes no repository-wide knowledge lifecycle source or roadmap criteria.

## Risk and recovery

The fixed branch ref uses an exact predecessor lease. Changed intent, a failed generator, a version already tagged, or a concurrent ref change stops the write. A dispatched run of \`ade-release-preparation.yml\` refreshes the candidate from main's verified head. No dedicated secret scan ran, so that checklist item remains open.

## Checklist

- [ ] I read \`AGENTS.md\` and the relevant linked entrypoints before changing bytes.
- [x] I reviewed every touched source against \`docs/foundation/code-convention.md\`. N/A: No source module changed.
- [x] Repository-authored state is bounded; this change adds neither an append-only file nor a one-file-per-operation archive.
- [x] Lervo-managed, generated, and user-owned bytes retain distinct owners.
- [x] Affected documentation and roadmap completion criteria are current. N/A: Only the generated ADE release notes change.
- [ ] Relevant tests and required Lervo migration/lint checks pass, and the pull request's Code quality run passed \`pnpm quality:check\`. Exact candidate CI is pending.
- [ ] No secret, mutable credential, or unsupported authority is included.

${managedEnd}
`;
  return keepUnmanagedBody({ generated, existingBody, managedStart, managedEnd });
}
