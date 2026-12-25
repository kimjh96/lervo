// What an agent learned, kept with the work command that ends or changes its work (ADR-0726
// decision 1): `--learned <text>` on `lervo work done`, `return`, and `ask`. Lervo names a new
// subject from the paths, and only the agent replaces a lesson (pli_c7f6360a); filler is refused; and a
// new version starts from the text the session saw, or keeps the text it did not see beside its own
// (decision 5). Nothing here calls an AI, and a lesson that is refused never undoes the work change
// it came with.
import {
  agentMemoryEntryProblem,
  agentMemoryKeptBeside,
  type AgentMemoryEntry,
  type AgentMemoryKind,
} from "@lervo/repository-knowledge";
import {
  agentMemoryEvidenceOf,
  createAgentMemoryEvidenceCheck,
  readAgentMemory,
  recordAgentMemory,
  resolveAgentMemoryRefs,
  type StoredAgentMemory,
} from "@lervo/repository-knowledge-runtime";

import { unmergedLines, writeBase, type SeenMemory } from "./agent-memory-seen.js";
import { learnedPaths } from "./work-learned-paths.js";
import { chooseLearnedSubject, lessonWords, type LearnedSubject } from "./work-learned-subject.js";

/** `--learned none`: the agent says it learned nothing worth keeping. Always accepted. */
export const LEARNED_NONE = "none";
const LEARNED_MINIMUM_CHARACTERS = 40;
/** A lesson whose words mostly come from the work's title and finished-when restates the record. */
const RESTATED_SHARE = 0.6;
export const LEARNED_KINDS = ["result", "decision", "feedback"] as const;

/** Why a lesson is filler, or null when it says something. */
export function learnedFillerReason(
  text: string,
  record: { readonly title: string; readonly doneWhen: string },
): string | null {
  if ([...text.trim()].length < LEARNED_MINIMUM_CHARACTERS)
    return `it is under ${LEARNED_MINIMUM_CHARACTERS} characters, too short to say what was learned`;
  const said = lessonWords(
    text.replace(/(?:commit:|pr:|plan:)?(?:\bpli_[0-9a-f]+\b|#\d+\b|\b[0-9a-f]{7,40}\b)/gu, " "),
  );
  if (said.length === 0) return "it only names a reference";
  const record_ = new Set(lessonWords(`${record.title} ${record.doneWhen}`));
  const restated = said.filter((word) => record_.has(word)).length / said.length;
  if (restated > RESTATED_SHARE) return "it restates the work's title and finished-when condition";
  return null;
}

/**
 * The agent's own lesson item on `subject`, whatever its state: the store keys an agent-level
 * item by agent and subject, so a dormant entry or a commitment there is that item. An entry that
 * rose to the role or the repository is another item and never the base (Orin, #1240).
 */
export function existingLesson(
  own: readonly StoredAgentMemory[],
  subject: string,
): StoredAgentMemory | null {
  return own.find(({ entry }) => entry.level === "agent" && entry.subject === subject) ?? null;
}

export interface LearnedRequest {
  readonly text: string;
  readonly kind?: string;
  readonly subject?: string;
  readonly newSubject?: string;
  readonly paths: readonly string[];
  readonly commit: string | null;
  readonly record: { readonly itemId: string; readonly title: string; readonly doneWhen: string };
  readonly agent: { readonly agentId: string; readonly workspaceId: string };
  readonly sessionDigest: string;
  /** What the session saw of its memory: the base of the lesson's version. */
  readonly seen: SeenMemory;
  readonly repositoryRoot: string;
  readonly storage: Parameters<typeof recordAgentMemory>[0];
  readonly readPlanLedger: Parameters<typeof createAgentMemoryEvidenceCheck>[0]["readPlanLedger"];
  readonly now: Date;
}

/** What keeping a lesson said, and the version the session was shown in saying it. */
export interface LearnedOutcome {
  readonly line: string;
  readonly shown: { readonly itemId: string; readonly contentHash: string } | null;
}

/**
 * A lesson checked before the work changes (pli_dcb45a59): the entry to write and the version it
 * starts from, nothing for `none`, or why it cannot be kept, which refuses the whole command.
 */
export type LearnedPlan =
  | { readonly none: true }
  | {
      readonly refusal: string;
      /** The command's error code, when the refusal has one of its own. */
      readonly code?: string;
      /** A version the refusal showed in full, which the session's next write starts from. */
      readonly shown?: { readonly itemId: string; readonly contentHash: string };
      /** Set when only naming a subject keeps the lesson: the same command is refused again. */
      readonly names?: true;
    }
  | {
      readonly entry: AgentMemoryEntry;
      readonly base: string | null;
      readonly existing: StoredAgentMemory | null;
    };

/** Checks everything that could keep the lesson from being written, before anything changes. */
export async function prepareLearned(request: LearnedRequest): Promise<LearnedPlan> {
  if (request.text.trim().toLowerCase() === LEARNED_NONE) return { none: true };
  const filler = learnedFillerReason(request.text, request.record);
  if (filler !== null) return { refusal: `${filler}.` };
  const kind = (request.kind ??
    (request.commit === null ? "decision" : "result")) as AgentMemoryKind;
  if (!(LEARNED_KINDS as readonly string[]).includes(kind))
    return { refusal: `--learned-kind is one of ${LEARNED_KINDS.join(", ")}.` };
  const given = await learnedPaths(request);
  if ("refusal" in given) return given;
  const { paths } = given;
  const own = (await readAgentMemory(request.storage, request.agent.agentId)).entries;
  const live = own.filter(
    ({ entry }) =>
      (entry.dormant ?? null) === null && entry.level === "agent" && entry.kind !== "commitment",
  );
  const chosen = chooseLearnedSubject({
    paths,
    entries: live,
    named: own.filter(({ entry }) => entry.level === "agent"),
    ...(request.subject === undefined ? {} : { subject: request.subject }),
    ...(request.newSubject === undefined ? {} : { newSubject: request.newSubject }),
  });
  if ("refusal" in chosen)
    return chosen.lesson === undefined
      ? { refusal: chosen.refusal }
      : {
          refusal: `${chosen.refusal} Its text now:\n${chosen.lesson.entry.text}`,
          shown: { itemId: chosen.lesson.itemId, contentHash: chosen.lesson.contentHash },
          names: true,
        };
  // The store keeps one item per agent and subject, whatever its state: a dormant entry or a
  // commitment on the subject is that item too (Orin, #1240). A text the session did not see is
  // kept beside the lesson; one that is not delivered, and so cannot be, is never replaced unseen.
  const existing = existingLesson(own, chosen.subject);
  const base =
    existing === null ? null : writeBase(request.seen, existing.itemId, existing.contentHash);
  if (existing !== null && base !== existing.contentHash && !agentMemoryKeptBeside(existing.entry))
    return {
      refusal: unseenLine(chosen.subject, existing),
      shown: { itemId: existing.itemId, contentHash: existing.contentHash },
    };
  const entry = await learnedEntry(request, chosen, kind, paths);
  const problem = agentMemoryEntryProblem(entry);
  if (problem !== null) return { refusal: problem };
  const unproven = await evidenceRefusal(request, entry);
  return unproven === null ? { entry, base, existing } : { refusal: unproven };
}

/** Why the entry's evidence does not hold, or null; a check that cannot finish refuses too. */
async function evidenceRefusal(
  request: LearnedRequest,
  entry: AgentMemoryEntry,
): Promise<string | null> {
  const check = createAgentMemoryEvidenceCheck({
    repositoryRoot: request.repositoryRoot,
    readPlanLedger: request.readPlanLedger,
  });
  for (const evidence of entry.source.evidence) {
    const verdict = await check(evidence, entry.kind);
    if (verdict.verdict === "missing")
      return `its evidence ${JSON.stringify(evidence)} does not show this ${entry.kind}; name another --learned-kind or commit.`;
    if (verdict.verdict === "unverified")
      return `its evidence could not be checked (${verdict.reason}); run the command again.`;
  }
  return null;
}

/** Writes a lesson the check accepted, after the work changed. */
export async function writeLearned(
  request: LearnedRequest,
  plan: Extract<LearnedPlan, { entry: AgentMemoryEntry }>,
): Promise<LearnedOutcome> {
  const { entry, base, existing } = plan;
  const recorded = await recordAgentMemory(request.storage, {
    entry,
    checkEvidence: createAgentMemoryEvidenceCheck({
      repositoryRoot: request.repositoryRoot,
      readPlanLedger: request.readPlanLedger,
    }),
    expectedContentHash: base,
    ifBaseMoved: "keep_both",
    // A lesson about this work merges nothing: texts kept beside its base stay (#1243's real run).
    replaces: "own_text",
  });
  const line =
    recorded.unmerged.length > 0
      ? `Kept what you learned in your lesson "${entry.subject}" (${recorded.itemId}).`
      : existing === null
        ? `Kept what you learned as your lesson "${entry.subject}" (${recorded.itemId}).`
        : `Kept what you learned as the whole new text of your lesson "${entry.subject}" (${recorded.itemId}); its earlier text stays in its history.`;
  return {
    line: [
      line,
      ...unmergedLines({
        subject: entry.subject,
        kind: entry.kind,
        text: entry.text,
        unmerged: recorded.unmerged,
      }),
    ].join("\n"),
    shown: { itemId: recorded.itemId, contentHash: recorded.contentHash },
  };
}

/** Checks and writes the lesson in one step, saying why one was not kept. */
export async function keepLearned(request: LearnedRequest): Promise<LearnedOutcome> {
  const plan = await prepareLearned(request);
  if ("none" in plan) return { line: "", shown: null };
  if ("refusal" in plan)
    return { line: `What you learned was not kept: ${plan.refusal}`, shown: null };
  return writeLearned(request, plan);
}

/**
 * Why a lesson waits for the session to see the one it would replace, with that lesson's text. What
 * to do next depends on whether the work changed, so the caller says it (Bora, #1276).
 */
function unseenLine(subject: string, existing: StoredAgentMemory): string {
  const resting = (existing.entry.dormant ?? null) === null ? "" : " (dormant)";
  return [
    `your lesson "${subject}"${resting} holds text this session had not seen, so it was not replaced. Its text now:`,
    existing.entry.text,
  ].join("\n");
}

/** What a refusal before any change says: what to add or change before running the command again. */
export function refusedFirstText(plan: Extract<LearnedPlan, { refusal: string }>): string {
  if (plan.names === true)
    return `Nothing was changed: what you learned was not kept: ${plan.refusal}\nRun the command again with one of those, or with --learned none.`;
  return plan.shown === undefined
    ? `Nothing was changed: what you learned cannot be kept: ${plan.refusal} Fix --learned, or give --learned none, and run the same command again.`
    : `Nothing was changed: ${plan.refusal}\nRun the same command again to replace it with your lesson, which then must say all of it; or give --learned none.`;
}

/** What a lesson that became unkeepable after the work changed says: keep it by itself. */
export function notKeptAfterChangeText(refusal: string, text: string): string {
  return `The work changed, but what you learned was not kept: ${refusal}\nKeep it with \`lervo agent memory record\`: ${text.trim()}`;
}

/** The entry a lesson writes; exported for its test. */
export async function learnedEntry(
  request: LearnedRequest,
  { subject, fromPaths }: Extract<LearnedSubject, { subject: string }>,
  kind: AgentMemoryKind,
  paths: readonly string[],
): Promise<AgentMemoryEntry> {
  const evidence =
    request.commit === null
      ? []
      : (
          await resolveAgentMemoryRefs(request.repositoryRoot, [
            { kind: "commit", sha: request.commit },
          ])
        ).map(agentMemoryEvidenceOf);
  return {
    schemaVersion: 1,
    agentId: request.agent.agentId,
    workspaceId: request.agent.workspaceId,
    subject,
    kind,
    text: request.text.trim(),
    scope: { paths: [...new Set(paths)], actions: [] },
    source: {
      origin: "agent_record",
      sessionDigest: request.sessionDigest,
      workDigest: null,
      evidence,
    },
    anchors: [],
    closesOn: [],
    waitsOn: null,
    level: "agent",
    // Kept only when this lesson creates the item: the store carries an item's origin (#1381).
    subjectFrom: fromPaths === true ? "paths" : "agent",
    recordedAt: request.now.toISOString(),
  };
}
