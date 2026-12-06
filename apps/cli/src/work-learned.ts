// What an agent learned, kept with the work command that ends or changes its work (ADR-0726
// decision 1): `--learned <text>` on `lervo work done`, `return`, and `ask`. Lervo, not
// the agent, chooses the subject, so lessons join instead of scattering; filler is refused; and a
// new version starts from the text the session saw, or keeps the text it did not see beside its own
// (decision 5). Nothing here calls an AI, and a lesson that is refused never undoes the work change
// it came with.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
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

/** The longest directory the paths share, or the first path's directory. */
export function commonDirectory(paths: readonly string[]): string {
  const parts = paths.map((path) => path.split("/").slice(0, -1));
  const first = parts[0] ?? [];
  let length = 0;
  while (
    length < first.length &&
    parts.every((part) => part[length] === first[length] && part.length > length)
  )
    length += 1;
  return length === 0 ? first.join("/") || "." : first.slice(0, length).join("/");
}

function overlaps(entryPath: string, path: string): boolean {
  const prefix = entryPath.replace(/\*+.*$/u, "");
  return entryPath === path || (prefix !== "" && path.startsWith(prefix));
}

export type LearnedSubject =
  | { readonly subject: string; readonly joins: StoredAgentMemory | null }
  | { readonly refusal: string };

/** The subject a lesson joins or starts: Lervo's choice, from the paths it is about. */
export function chooseLearnedSubject(input: {
  readonly paths: readonly string[];
  readonly entries: readonly StoredAgentMemory[];
  readonly subject?: string;
  readonly newSubject?: string;
}): LearnedSubject {
  const bySubject = (subject: string) =>
    input.entries.find((stored) => stored.entry.subject === subject) ?? null;
  if (input.newSubject !== undefined)
    return { subject: input.newSubject, joins: bySubject(input.newSubject) };
  if (input.subject !== undefined) {
    const joins = bySubject(input.subject);
    if (joins !== null) return { subject: input.subject, joins };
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
  const scored = input.entries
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
  const subject = commonDirectory(input.paths);
  return { subject, joins: bySubject(subject) };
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

const said = (line: string): LearnedOutcome => ({ line, shown: null });

/** Keeps the lesson, and says what happened; a refusal never fails the command. */
export async function keepLearned(request: LearnedRequest): Promise<LearnedOutcome> {
  if (request.text.trim().toLowerCase() === LEARNED_NONE) return said("");
  const filler = learnedFillerReason(request.text, request.record);
  if (filler !== null) return said(`What you learned was not kept: ${filler}.`);
  const kind = (request.kind ??
    (request.commit === null ? "decision" : "result")) as AgentMemoryKind;
  if (!(LEARNED_KINDS as readonly string[]).includes(kind))
    return said(
      `What you learned was not kept: --learned-kind is one of ${LEARNED_KINDS.join(", ")}.`,
    );
  const paths =
    request.paths.length > 0 || request.commit === null
      ? [...request.paths]
      : await commitFiles(request.repositoryRoot, request.commit);
  const own = (await readAgentMemory(request.storage, request.agent.agentId)).entries;
  const live = own.filter(
    ({ entry }) =>
      (entry.dormant ?? null) === null && entry.level === "agent" && entry.kind !== "commitment",
  );
  const chosen = chooseLearnedSubject({
    paths,
    entries: live,
    ...(request.subject === undefined ? {} : { subject: request.subject }),
    ...(request.newSubject === undefined ? {} : { newSubject: request.newSubject }),
  });
  if ("refusal" in chosen) return said(`What you learned was not kept: ${chosen.refusal}`);
  // The store keeps one item per agent and subject, whatever its state: a dormant entry or a
  // commitment on the subject is that item too (Orin, #1240). A text the session did not see is
  // kept beside the lesson; one that is not delivered, and so cannot be, is never replaced unseen.
  const existing = existingLesson(own, chosen.subject);
  const base =
    existing === null ? null : writeBase(request.seen, existing.itemId, existing.contentHash);
  if (existing !== null && base !== existing.contentHash && !agentMemoryKeptBeside(existing.entry))
    return said(unseenLine(chosen.subject, existing, kind));
  const recorded = await recordAgentMemory(request.storage, {
    entry: await learnedEntry(request, chosen.subject, kind, paths),
    checkEvidence: createAgentMemoryEvidenceCheck({
      repositoryRoot: request.repositoryRoot,
      readPlanLedger: request.readPlanLedger,
    }),
    expectedContentHash: base,
    ifBaseMoved: "keep_both",
  });
  const text = request.text.trim();
  const line =
    recorded.unmerged.length > 0
      ? `Kept what you learned in your lesson "${chosen.subject}" (${recorded.itemId}).`
      : existing === null
        ? `Kept what you learned as your lesson "${chosen.subject}" (${recorded.itemId}).`
        : `Kept what you learned as the whole new text of your lesson "${chosen.subject}" (${recorded.itemId}); its earlier text stays in its history.`;
  return {
    line: [
      line,
      ...unmergedLines({ subject: chosen.subject, kind, text, unmerged: recorded.unmerged }),
    ].join("\n"),
    shown: { itemId: recorded.itemId, contentHash: recorded.contentHash },
  };
}

function unseenLine(subject: string, existing: StoredAgentMemory, kind: AgentMemoryKind): string {
  return [
    `What you learned goes to your lesson "${subject}"${(existing.entry.dormant ?? null) === null ? "" : " (dormant)"}, which this session has not seen; it was not changed. Its text now:`,
    existing.entry.text,
    `Write its whole new text with \`lervo agent memory record --kind ${kind} --subject "${subject}" --stdin\`.`,
  ].join("\n");
}

async function learnedEntry(
  request: LearnedRequest,
  subject: string,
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
    recordedAt: request.now.toISOString(),
  };
}
