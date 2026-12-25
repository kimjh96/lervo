// Practice as an authority-aware writer (ADR-0687, rollout step 4). While the repository holds its
// knowledge, a learned skill is a reviewed file under `.agents/skills/`. Once the store holds it, the
// skill is a `learned_skill` store item and the repository is not written. A checkout whose event
// writer cannot write the store yet waits, and the reviewed draft is written after the upgrade.
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  canonicalJson,
  knowledgeSkillItemId,
  sha256,
  type KnowledgeWriteDecision,
} from "@lervo/repository-knowledge";

import { assertNotKnowledgeStoreView } from "./knowledge-store-view-location.js";
import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import {
  KnowledgeStoreError,
  readKnowledgeStore,
  recordKnowledgeWriteFailure,
  writeKnowledge,
} from "./knowledge-store.js";
import {
  KNOWLEDGE_WRITER_UPGRADE_PENDING,
  knowledgeHeldAsFiles,
  knowledgeOwnerWriteRoute,
  withKnowledgeStoreAt,
} from "./knowledge-write-route.js";
import type { GeneratedPracticeSkill, PracticeCandidate, PracticeState } from "./practice-state.js";
import { practiceFunnel } from "./practice-state.js";
import { writePracticeState } from "./practice-store.js";
import { ordinaryConvergenceSourceBytes } from "./source-file.js";

/** Whether a skill people wrote takes this name in the repository (migration, learned skills). */
async function repositorySkillTaken(
  root: string,
  state: PracticeState,
  path: string,
): Promise<boolean> {
  const present = await lstat(resolve(root, path)).then(
    () => true,
    () => false,
  );
  if (!present) return false;
  let hash: string;
  try {
    hash = sha256(ordinaryConvergenceSourceBytes(root, path, 8192));
  } catch {
    return true;
  }
  return !state.generated.some((skill) => skill.path === path && skill.versionHash === hash);
}

/**
 * A restore recorded between the route and the write: the repository holds the knowledge again, so
 * the caller writes the skill file there instead of a store item no reader would see.
 */
function leftTheStore(error: unknown): "repository" {
  if (error instanceof KnowledgeStoreError && error.code === "knowledge_write_raced")
    return "repository";
  throw error;
}

/**
 * Writes a reviewed practice draft where the knowledge route says. `false` means the repository
 * holds the knowledge, so the caller writes the skill file as before. `held` throws the practice
 * wait `knowledge_writer_upgrade_pending`, which resumes the candidate a minute later.
 */
export async function materializePracticeByRoute(
  context: InstructionCaptureContext,
  state: PracticeState,
  candidate: PracticeCandidate,
  skill: { name: string; draft: string },
): Promise<boolean> {
  const { name, draft } = skill;
  const root = context.storage.paths.repositoryRoot;
  await assertNotKnowledgeStoreView(root, "Practice");
  const decision = await withKnowledgeStoreAt(
    root,
    async (storage): Promise<KnowledgeWriteDecision | "repository" | "taken"> => {
      const route = knowledgeOwnerWriteRoute(storage);
      if (knowledgeHeldAsFiles(route)) return "repository";
      if (route.route === "held") throw new Error(KNOWLEDGE_WRITER_UPGRADE_PENDING);
      const bytes = new TextEncoder().encode(draft);
      const contentHash = sha256(bytes);
      const requestId = `kwr_${sha256(canonicalJson({ practice: candidate.candidateId, contentHash })).slice(7, 31)}`;
      // A store skill never shares its name with a skill people keep in the repository, so a
      // provider never discovers one skill while the index shows another under that name.
      if (await repositorySkillTaken(root, state, `.agents/skills/${name}/SKILL.md`)) {
        recordKnowledgeWriteFailure(
          storage,
          { requestId, origin: "lervo", failureCode: "skill_name_taken", retryable: false },
          context.now(),
        );
        return "taken";
      }
      return writeKnowledge(storage, {
        request: {
          requestId,
          origin: "lervo",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [{ itemId: knowledgeSkillItemId(name), kind: "learned_skill", contentHash }],
        },
        contents: new Map([[contentHash, bytes]]),
        writer: "local",
        now: context.now(),
        whileStoreAuthority: true,
      }).catch(leftTheStore);
    },
  );
  if (decision === "repository") return false;
  if (decision === "taken") {
    candidate.reason = "user_owned_skill";
    return true;
  }
  if (decision.outcome === "rejected") throw new Error("review_invalid");
  candidate.state = "materialized";
  candidate.reason = null;
  practiceFunnel(state, context.now(), "materialized");
  await writePracticeState(root, state, context.now());
  return true;
}

/**
 * Retires an unused learned skill where the knowledge route says. `false` means the repository
 * holds the knowledge, so the caller removes the skill file as before. Under the store, the skill's
 * store item is removed, which history keeps, and the repository is not written.
 */
export async function retirePracticeByRoute(
  context: InstructionCaptureContext,
  state: PracticeState,
  skill: GeneratedPracticeSkill,
): Promise<boolean> {
  const root = context.storage.paths.repositoryRoot;
  await assertNotKnowledgeStoreView(root, "Practice");
  const routed = await withKnowledgeStoreAt(root, async (storage) => {
    const route = knowledgeOwnerWriteRoute(storage);
    if (knowledgeHeldAsFiles(route)) return false;
    if (route.route === "held") throw new Error(KNOWLEDGE_WRITER_UPGRADE_PENDING);
    const ledger = readKnowledgeStore(storage);
    const itemId = knowledgeSkillItemId(skill.name);
    if (ledger.items.get(itemId)?.kind === "learned_skill") {
      const decision = await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${sha256(canonicalJson({ retire: skill.candidateId, itemId })).slice(7, 31)}`,
          origin: "lervo",
          baseVersion: ledger.version,
          afterRequestIds: [],
          changes: [{ itemId, kind: "learned_skill", contentHash: null }],
        },
        contents: new Map(),
        writer: "local",
        now: context.now(),
        whileStoreAuthority: true,
      }).catch(leftTheStore);
      if (decision === "repository") return false;
      if (decision.outcome === "rejected") throw new Error("target_changed");
    }
    return true;
  });
  if (!routed) return false;
  const candidate = state.candidates.find((entry) => entry.candidateId === skill.candidateId);
  if (candidate) candidate.state = "retired";
  state.generated = state.generated.filter((entry) => entry !== skill);
  return true;
}
