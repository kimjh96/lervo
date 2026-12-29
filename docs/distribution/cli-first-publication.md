# CLI first publication on npm

Status: `active`
As of: 2026-12-29

This page is the entry to the tooling that would publish `@lervo/cli` on the public npm registry for the first time. The tooling exists and is tested; on 2026-12-29 the registry answered 404 for `@lervo/cli`. GitHub releases, described in [CLI version and release management](cli-version-management.md), do not use it.

The code is `scripts/release/first-publication/`, divided into transition, metadata, workflow, stage, evidence, adapters, and shared lifecycle code. The root `package.json` names every command:

| Commands                                                                  | What they cover                                                              |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `release:attestation:*`                                                   | Prepare and verify the attestation of a release artifact                     |
| `release:publication:*`, `release:publisher:readiness`                    | Whether a release may be published, staging, and Trusted Publisher readiness |
| `release:bootstrap:preflight`, `:plan`, `:blockers`, `:external-evidence` | Read-only reports before anything is armed                                   |
| `release:bootstrap:metadata-*`                                            | Preview, permit, apply, and verify the package metadata change               |
| `release:bootstrap:workflow-*`                                            | Activate the stage-only workflow and collect its evidence                    |
| `release:bootstrap:stage-*`                                               | Stage result, review, approval, and the evidence bundle                      |
| `release:bootstrap:authorize`, `:arm`, `:transition`                      | One-time authorization and the recorded transition                           |
| `release:bootstrap:reconcile`, `:resolve`, `:completion-inspect`          | An unknown publication outcome, and the completion records                   |

A read-only report never permits a publication, and an unknown outcome is reconciled before anything is tried again. The decisions below hold the exact contracts.

## Decisions

- [ADR-0094: Consumer verification of CLI release attestations](../decisions/release/assurance/0094-cli-release-attestation-consumer-verification.md)
- [ADR-0095: CLI release publication eligibility and authority boundary](../decisions/release/assurance/0095-cli-release-publication-authorization.md)
- [ADR-0096: CLI Trusted Publisher readiness contract](../decisions/release/assurance/0096-cli-trusted-publisher-readiness.md)
- [ADR-0098: CLI first-publication execution and transition receipts](../decisions/release/bootstrap/0098-cli-first-publication-execution-transition-receipts.md)
- [ADR-0099: Durable storage and interactive adapter for CLI first publication](../decisions/release/bootstrap/0099-cli-first-publication-durable-interactive-adapter.md)
- [ADR-0100: Read-only CLI first-publication preflight report](../decisions/release/bootstrap/0100-cli-first-publication-read-only-preflight-report.md)
- [ADR-0101: CLI first-publication preflight command](../decisions/release/bootstrap/0101-cli-first-publication-preflight-command.md)
- [ADR-0102: CLI first-publication execution plan and unarmed boundary](../decisions/release/bootstrap/0102-cli-first-publication-execution-plan.md)
- [ADR-0103: CLI first-publication execution-plan command](../decisions/release/bootstrap/0103-cli-first-publication-execution-plan-command.md)
- [ADR-0104: CLI first-publication activation blocker report](../decisions/release/bootstrap/0104-cli-first-publication-activation-blocker-report.md)
- [ADR-0105: CLI first-publication metadata decision and write-free preview](../decisions/release/bootstrap/0105-cli-first-publication-metadata-preview.md)
- [ADR-0106: CLI first-publication package-metadata patch candidate](../decisions/release/bootstrap/0106-cli-first-publication-package-metadata-candidate.md)
- [ADR-0107: CLI first-publication package-metadata apply permit](../decisions/release/bootstrap/0107-cli-first-publication-package-metadata-apply-permit.md)
- [ADR-0108: CLI first-publication package-metadata apply transaction](../decisions/release/bootstrap/0108-cli-first-publication-package-metadata-apply-transaction.md)
- [ADR-0109: Post-apply verification of CLI first-publication package metadata](../decisions/release/bootstrap/0109-cli-first-publication-package-metadata-post-apply-verification.md)
- [ADR-0110: CLI first-publication external-requirement evidence report](../decisions/release/bootstrap/0110-cli-first-publication-external-requirement-evidence-report.md)
- [ADR-0111: CLI first-publication bootstrap v2 evidence binding](../decisions/release/bootstrap/0111-cli-first-publication-bootstrap-v2-evidence-integration.md)
- [ADR-0112: One-time CLI first-publication arming authorization](../decisions/release/bootstrap/0112-cli-first-publication-arming-authorization.md)
- [ADR-0113: Reconcile Unknown CLI First-Publication Outcomes](../decisions/release/bootstrap/0113-cli-first-publication-unknown-outcome-reconciliation.md)
- [ADR-0132: Inspect CLI First-Publication Completion Records](../decisions/release/bootstrap/0132-cli-first-publication-completion-inspection.md)
- [ADR-0123: Stage-Only Workflow Execution Evidence](../decisions/release/staging/0123-cli-stage-only-workflow-execution-evidence.md)
- [ADR-0124: npm Stage-Result Artifact Evidence](../decisions/release/staging/0124-cli-npm-stage-result-artifact-evidence.md)
- [ADR-0125: npm Staged-Package Review Evidence](../decisions/release/staging/0125-cli-npm-staged-package-review-evidence.md)
- [ADR-0126: npm Stage-Approval Authorization](../decisions/release/staging/0126-cli-npm-stage-approval-authorization.md)
- [ADR-0127: Durable npm Stage-Approval Records](../decisions/release/staging/0127-cli-npm-stage-approval-durable-records.md)
- [ADR-0128: Interactive npm Stage-Approval Execution](../decisions/release/staging/0128-cli-interactive-npm-stage-approval-execution.md)
- [ADR-0129: npm Stage-Approval Reconciliation Evidence](../decisions/release/staging/0129-cli-npm-stage-approval-reconciliation-evidence.md)
- [ADR-0130: Integrate Stage Approval into Publication Transition](../decisions/release/staging/0130-cli-stage-approval-transition-integration.md)
- [ADR-0131: Stage-Evidence Bundle Manifest](../decisions/release/staging/0131-cli-stage-evidence-bundle-manifest.md)
