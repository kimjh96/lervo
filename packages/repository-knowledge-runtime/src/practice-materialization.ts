import { lstat, mkdir, symlink } from "node:fs/promises";
import { resolve } from "node:path";
import {
  applyDurableKnowledgeOperations,
  authorizeCurrentRepositoryDocumentLayout,
  canonicalJson,
  practiceReviewValid,
  sanitizePracticeText,
  sha256,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";
import { repositoryPathWithinScope } from "@lervo/work-controller";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import type { PracticeCandidate, PracticeState } from "./practice-state.js";
import { practiceFunnel } from "./practice-state.js";
import { assertConvergenceDelegation, loadConvergenceDelegation } from "./delegation.js";
import { knowledgeOutputCommitGrant, CONVERGENCE_HOST_TRAILER } from "./convergence-owner-fence.js";
import { KNOWLEDGE_OUTPUT_COMMIT_AUTHOR } from "./knowledge-output-commit.js";
import { loadPracticeCatalog } from "./practice-catalog.js";
import { ordinaryConvergenceSourceBytes } from "./source-file.js";
import { withPracticeAssignment } from "./practice-assignment.js";
import { discoverConvergenceBaseline } from "./baseline.js";
import {
  assertConvergenceSourceCurrent,
  assertConvergenceSourceExact,
} from "./convergence-source-fence.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { sealCanonicalDrafts } from "./canonical-workspace.js";
import { prepareCanonicalGitIntegration } from "./canonical-integration-candidate.js";
import { recordConvergenceMaterialization } from "./materialization-event.js";
import { writePracticeState } from "./practice-store.js";
import { requestPracticeWriteScope } from "./practice-scope.js";
import { commitKnowledgeOutputPaths } from "./freshness-commit.js";
import { assertPracticeCheckoutBase } from "./practice-checkout-base.js";
import { materializePracticeByRoute } from "./practice-store-materialization.js";

export function practiceWriteAuthority(roots: string[]): boolean {
  return roots.some((r) => repositoryPathWithinScope(".agents/skills", r));
}

export async function createPracticeClaudeLink(
  root: string,
  name: string,
  roots: string[],
): Promise<boolean> {
  if (
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name) ||
    !roots.some((r) => repositoryPathWithinScope(".claude/skills", r))
  )
    return false;
  let directory = root;
  for (const part of [".claude", "skills"]) {
    directory = resolve(directory, part);
    await mkdir(directory, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
  }
  try {
    await symlink(`../../.agents/skills/${name}`, resolve(directory, name));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/**
 * The skill file's current hash, which must be the one the review saw and, when present, one Lervo
 * generated; otherwise the candidate is assessed again.
 */
function reviewedPracticeTarget(
  root: string,
  path: string,
  state: PracticeState,
  candidate: PracticeCandidate,
): string | null {
  let current: string | null = null;
  try {
    current = sha256(ordinaryConvergenceSourceBytes(root, path, 8192));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new Error("target_changed", { cause: error });
  }
  if (
    current !== candidate.targetHash ||
    (current !== null && !state.generated.some((s) => s.path === path && s.versionHash === current))
  ) {
    candidate.state = "assessed";
    throw new Error("target_changed");
  }
  return current;
}

/** The current delegation, once it covers the skill folder; otherwise it asks for that scope. */
async function practiceWriteDelegation(
  context: InstructionCaptureContext,
  candidate: PracticeCandidate,
) {
  const root = context.storage.paths.repositoryRoot;
  const loaded = await loadConvergenceDelegation(root);
  const delegation = await assertConvergenceDelegation({
    repositoryRoot: root,
    projectId: context.storage.manifest.projectId,
    expectedHash: loaded?.contentHash ?? null,
    provider: context.provider,
    now: context.now(),
  });
  if (!practiceWriteAuthority(delegation.normalizationRoots)) {
    candidate.reason = "publication_authority_missing";
    await requestPracticeWriteScope(context);
    throw new Error("publication_authority_missing");
  }
  return delegation;
}

/**
 * The reviewed draft this write may use. The stored draft passed the private-text check of its
 * day; what leaves the state passes the one of now. A draft it refuses is dropped, its candidate
 * is closed, and nothing is returned.
 */
function reviewedDraftToWrite(state: PracticeState, candidate: PracticeCandidate, now: Date) {
  const { draft, draftHash, review, drafterAgentId, drafterSessionId } = candidate;
  if (!draft || !draftHash || !review || !drafterAgentId || !drafterSessionId)
    throw new Error("review_invalid");
  if (sanitizePracticeText(draft) === draft)
    return { draft, draftHash, review, drafterAgentId, drafterSessionId };
  candidate.state = "reviewed_rejected";
  candidate.reason = "private_draft";
  candidate.draft = null;
  practiceFunnel(state, now, "accepted", "private_draft");
  return null;
}

/** Exact review, current catalog and target preimage precede every delegated repository effect. */
export async function materializePractice(
  context: InstructionCaptureContext,
  state: PracticeState,
  candidate: PracticeCandidate,
): Promise<void> {
  const root = context.storage.paths.repositoryRoot;
  const delegation = await practiceWriteDelegation(context, candidate);
  const grant = await knowledgeOutputCommitGrant(root, context.now().getTime());
  if (!grant.allowed) return;
  const reviewed = reviewedDraftToWrite(state, candidate, context.now());
  if (!reviewed) return;
  const catalog = await loadPracticeCatalog(root, delegation, state);
  if (
    !catalog.complete ||
    !practiceReviewValid({
      expected: {
        draftHash: sha256(reviewed.draft),
        evidenceHashes: candidate.evidenceHashes,
        targetHash: candidate.targetHash,
        catalogDigest: catalog.digest,
      },
      review: reviewed.review,
      drafterAgentId: reviewed.drafterAgentId,
      drafterSessionId: reviewed.drafterSessionId,
    })
  ) {
    candidate.state = "assessed";
    candidate.review = null;
    throw new Error("review_invalid");
  }
  const name = /^name: ([a-z0-9-]+)$/mu.exec(reviewed.draft)?.[1];
  if (!name) throw new Error("review_invalid");
  const path = `.agents/skills/${name}/SKILL.md`;
  if (candidate.overlap === "partial_overlap" && !candidate.targetOwned) {
    candidate.reason = "user_owned_skill";
    return;
  }
  const current = reviewedPracticeTarget(root, path, state, candidate);
  // ADR-0687: once the store holds the knowledge, the skill is written there, not here.
  if (await materializePracticeByRoute(context, state, candidate, { name, draft: reviewed.draft }))
    return;
  await assertPracticeCheckoutBase(root);
  const linkRoots = [...delegation.canonicalRoots, ...delegation.normalizationRoots];
  const linkPath = `.claude/skills/${name}`;
  const linkAbsent = await lstat(resolve(root, linkPath)).then(
    () => false,
    (e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return true;
    },
  );
  const links =
    linkAbsent && linkRoots.some((r) => repositoryPathWithinScope(".claude/skills", r))
      ? [{ path: linkPath, target: `../../.agents/skills/${name}` }]
      : [];
  const baseline = await discoverConvergenceBaseline(
    root,
    context.storage.events,
    context.storage.artifacts,
  );
  const input: KnowledgeConvergenceInput = {
    schemaVersion: 1,
    obligationId: candidate.candidateId,
    baseline,
    snapshotHash: baseline.sourceSnapshotHash,
    receipts: [],
    stageData: { practiceCandidateId: candidate.candidateId, draftHash: reviewed.draftHash },
  };
  const runtime: ConvergenceRuntimeContext = {
    ...context,
    liveWorkPending: context.liveWorkPending,
    assertSourceExact: (state) => assertConvergenceSourceExact(runtime, state),
    assertSourceCurrent: (state) => assertConvergenceSourceCurrent(runtime, state),
  };
  const drafts = [{ path, beforeHash: current, content: reviewed.draft }];
  const paths = [path, ...links.map((l) => l.path)];
  const sealed = await withPracticeAssignment({
    context,
    role: "writer",
    key: `${candidate.candidateId}:${reviewed.draftHash}`,
    paths,
    run: (authority) =>
      sealCanonicalDrafts(runtime, input, authority, drafts, {
        ...KNOWLEDGE_OUTPUT_COMMIT_AUTHOR,
        subject: "docs: learn reviewed portable practice",
        links,
        trailers: `Lervo-Practice-Candidate: ${candidate.candidateId}${grant.hostHash === null ? "" : `\n${CONVERGENCE_HOST_TRAILER}: ${grant.hostHash}`}`,
      }),
  });
  await withPracticeAssignment({
    context,
    role: "integrator",
    key: `${candidate.candidateId}:${reviewed.draftHash}:integration`,
    paths,
    run: async (authority) => {
      if (!(await knowledgeOutputCommitGrant(root, context.now().getTime())).allowed)
        throw new Error("publication_authority_missing");
      const integrated = await prepareCanonicalGitIntegration(
        runtime,
        input,
        authority,
        sealed.workspaceId,
      );
      const operations = [
        {
          path,
          action: current === null ? ("create" as const) : ("update" as const),
          ownership: "lervo_generated" as const,
          mediaType: "text/markdown" as const,
          content: reviewed.draft,
          desiredHash: reviewed.draftHash,
          ...(current === null ? {} : { expectedCurrentHash: current }),
        },
      ];
      const planId = `kstruct_${sha256(canonicalJson([candidate.candidateId, operations])).slice(7, 31)}`;
      const documentLayoutPermit = await authorizeCurrentRepositoryDocumentLayout({
        repositoryRoot: root,
        operations,
      });
      // The root write, its link and the materialization event follow; another writer must refuse.
      runtime.assertSourceExact(input);
      await applyDurableKnowledgeOperations({
        repositoryRoot: root,
        projectId: context.storage.manifest.projectId,
        planId,
        operations,
        documentLayoutPermit,
        receipt: {
          candidateId: candidate.candidateId,
          draftHash: reviewed.draftHash,
          integration: integrated.integration,
        },
        recordApplied: (receipt) =>
          recordConvergenceMaterialization(context.storage, {
            operation: "practice_skill",
            planId,
            sourceSnapshotId: baseline.sourceSnapshotId,
            policyHash: baseline.policyHash,
            receipt,
            created: current === null ? [path] : [],
            updated: current === null ? [] : [path],
            deleted: [],
            validation: { review: reviewed.review },
          }),
      });
      if (links.length) await createPracticeClaudeLink(root, name, linkRoots);
      return { targetCommit: integrated.integration.targetAfterCommit };
    },
  }).then((result) => {
    candidate.commit = result.targetCommit;
  });
  candidate.state = "materialized";
  candidate.reason = null;
  const publicationCommit = await commitKnowledgeOutputPaths({
    repositoryRoot: root,
    paths,
    subject: "docs: learn reviewed portable practice",
    trailer: { key: "Lervo-Practice-Candidate", candidateId: candidate.candidateId },
  });
  if (publicationCommit !== null) candidate.commit = publicationCommit;
  state.generated = state.generated.filter((s) => s.path !== path);
  state.generated.push({
    name,
    path,
    versionHash: reviewed.draftHash,
    candidateId: candidate.candidateId,
    commit: candidate.commit!,
    exposedAt: null,
    reevaluatedAt: null,
  });
  practiceFunnel(state, context.now(), "materialized");
  await writePracticeState(root, state, context.now());
}
