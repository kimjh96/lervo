// What an agent learned, kept with the work command that ends or changes its work (ADR-0726
// decision 1): `--learned <text>` on `lervo work done`, `return`, and `ask`. Lervo, not
// the agent, chooses the subject, so lessons join instead of scattering; filler is refused; and a
// new version starts from the text the session saw, or keeps the text it did not see beside its own
// (decision 5). Nothing here calls an AI, and a lesson that is refused never undoes the work change
// it came with.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  AGENT_MEMORY_LIST_LIMIT,
  agentMemoryEntryProblem,
  agentMemoryKeptBeside,
  agentMemoryPathsSubject,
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

const run = promisify(execFile);

/** `--learned none`: the agent says it learned nothing worth keeping. Always accepted. */
export const LEARNED_NONE = "none";
const LEARNED_MINIMUM_CHARACTERS = 40;
/** A lesson whose words mostly come from the work's title and finished-when restates the record. */
const RESTATED_SHARE = 0.6;
export const LEARNED_KINDS = ["result", "decision", "feedback"] as const;

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter(
    (word) => !/^[0-9a-f]{7,40}$/u.test(word) && !/^\d+$/u.test(word),
  );
}

/** Why a lesson is filler, or null when it says something. */
export function learnedFillerReason(
  text: string,
  record: { readonly title: string; readonly doneWhen: string },
): string | null {
  if ([...text.trim()].length < LEARNED_MINIMUM_CHARACTERS)
    return `it is under ${LEARNED_MINIMUM_CHARACTERS} characters, too short to say what was learned`;
  const said = words(
    text.replace(/(?:commit:|pr:|plan:)?(?:\bpli_[0-9a-f]+\b|#\d+\b|\b[0-9a-f]{7,40}\b)/gu, " "),
  );
  if (said.length === 0) return "it only names a reference";
  const record_ = new Set(words(`${record.title} ${record.doneWhen}`));
  const restated = said.filter((word) => record_.has(word)).length / said.length;
  if (restated > RESTATED_SHARE) return "it restates the work's title and finished-when condition";
  return null;
}

function overlaps(entryPath: string, path: string): boolean {
  const prefix = entryPath.replace(/\*+.*$/u, "");
  return entryPath === path || (prefix !== "" && path.startsWith(prefix));
}

export type LearnedSubject =
  | {
      readonly subject: string;
      readonly joins: StoredAgentMemory | null;
      /** Set when Lervo named the subject from the lesson's paths. */
      readonly fromPaths?: true;
    }
  | { readonly refusal: string };

/** The subject a lesson joins or starts: Lervo's choice, from the paths it is about. */
export function chooseLearnedSubject(input: {
  readonly paths: readonly string[];
  readonly entries: readonly StoredAgentMemory[];
  readonly subject?: string;
  readonly newSubject?: string;
  /** Every lesson of the agent's own, resting ones too, which `subject` may name (Bora, #1276). */
  readonly named?: readonly StoredAgentMemory[];
}): LearnedSubject {
  const bySubject = (subject: string) =>
    input.entries.find((stored) => stored.entry.subject === subject) ?? null;
  if (input.newSubject !== undefined)
    return { subject: input.newSubject, joins: bySubject(input.newSubject) };
  if (input.subject !== undefined) {
    const joins = bySubject(input.subject);
    if (joins !== null) return { subject: input.subject, joins };
    // A lesson of the agent's that rests is still its own: naming it is not a miss.
    if ((input.named ?? []).some((stored) => stored.entry.subject === input.subject))
      return { subject: input.subject, joins: null };
    const near = input.entries
      .map((stored) => stored.entry.subject)
      .filter((subject) => words(subject).some((word) => words(input.subject!).includes(word)));
    return {
      refusal: `you have no lesson on "${input.subject}"${near.length === 0 ? "" : `; near: ${near.join(", ")}`}. Name one of yours, or start one with --learned-new-subject.`,
    };
  }
  if (input.paths.length === 0)
    return {
      refusal:
        "it names no path and no subject. Add --learned-path, --learned-subject for one of your lessons, or --learned-new-subject.",
    };
  // Paths alone join only a lesson whose subject Lervo named from paths, as the entry records. A
  // topic the agent named keeps its text until the agent names it: overlapping paths, often globs
  // on a whole package, say where a lesson is delivered, not that a new one is about the same thing
  // (pli_16fa3fdf). A subject's shape says nothing of who named it (#1381).
  const scored = input.entries
    .filter((stored) => stored.entry.subjectFrom === "paths")
    .map((stored) => ({
      stored,
      score: input.paths.filter((path) =>
        stored.entry.scope.paths.some((entryPath) => overlaps(entryPath, path)),
      ).length,
    }))
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score);
  if (scored[0] !== undefined)
    return { subject: scored[0].stored.entry.subject, joins: scored[0].stored };
  const subject = agentMemoryPathsSubject(input.paths);
  if (subject === null)
    return {
      refusal:
        "its paths name no subject: a file at the repository root or under a directory such as .changes names none. Give --learned-new-subject <name>, or --learned-subject for one of your lessons.",
    };
  const named = [...(input.named ?? []), ...input.entries].find(
    (stored) => stored.entry.subject === subject,
  );
  if (named !== undefined && named.entry.subjectFrom !== "paths")
    return {
      refusal: `your lesson "${subject}" is a topic you named, so a lesson by its paths alone does not replace it. Give --learned-subject ${subject} to write its whole new text, or --learned-new-subject <name> for another topic.`,
    };
  return { subject, joins: bySubject(subject), fromPaths: true };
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

/** The files a commit changed, from Git; none when it cannot be read. */
export async function commitFiles(repositoryRoot: string, commit: string): Promise<string[]> {
  return run("git", ["show", "--name-only", "--pretty=format:", commit], {
    cwd: repositoryRoot,
    timeout: 5_000,
  }).then(
    ({ stdout }) => stdout.split("\n").filter((line) => line.trim() !== ""),
    () => [],
  );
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
      /** A version the refusal showed in full, which the session's next write starts from. */
      readonly shown?: { readonly itemId: string; readonly contentHash: string };
    }
  | {
      readonly entry: AgentMemoryEntry;
      readonly base: string | null;
      readonly existing: StoredAgentMemory | null;
    };

/** Paths a lesson is about, at most the entry's bound: a larger change names its directories. */
export function lessonPaths(paths: readonly string[]): string[] {
  let named = [...new Set(paths)];
  while (named.length > AGENT_MEMORY_LIST_LIMIT) {
    const up = [
      ...new Set(
        named.map((path) => {
          const parts = path.replace(/\/+$/u, "").split("/");
          return parts.length <= 1 ? "./" : `${parts.slice(0, -1).join("/")}/`;
        }),
      ),
    ];
    if (up.length === named.length && up.every((path, at) => path === named[at])) break;
    named = up;
  }
  return named.slice(0, AGENT_MEMORY_LIST_LIMIT);
}

/** Checks everything that could keep the lesson from being written, before anything changes. */
export async function prepareLearned(request: LearnedRequest): Promise<LearnedPlan> {
  if (request.text.trim().toLowerCase() === LEARNED_NONE) return { none: true };
  const filler = learnedFillerReason(request.text, request.record);
  if (filler !== null) return { refusal: `${filler}.` };
  const kind = (request.kind ??
    (request.commit === null ? "decision" : "result")) as AgentMemoryKind;
  if (!(LEARNED_KINDS as readonly string[]).includes(kind))
    return { refusal: `--learned-kind is one of ${LEARNED_KINDS.join(", ")}.` };
  const paths = lessonPaths(
    request.paths.length > 0 || request.commit === null
      ? request.paths
      : await commitFiles(request.repositoryRoot, request.commit),
  );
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
  if ("refusal" in chosen) return { refusal: chosen.refusal };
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

/** What a refusal before any change says: run the same command again, now that it was shown. */
export function refusedFirstText(plan: Extract<LearnedPlan, { refusal: string }>): string {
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
    ...(fromPaths === true ? { subjectFrom: "paths" as const } : {}),
    recordedAt: request.now.toISOString(),
  };
}
