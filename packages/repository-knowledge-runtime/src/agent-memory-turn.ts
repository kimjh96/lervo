import { execFile } from "node:child_process";

import {
  findAnchors,
  sanitizePracticeText,
  type AgentMemoryTurnEvidence,
  type PlanLedger,
} from "@lervo/repository-knowledge";

import type { QueuedAgentMemoryTurn } from "./agent-memory-queue.js";
import { boundedUtf8Tail } from "./instruction-capture-private-file.js";
import { extractPracticeSteps } from "./practice-transcript.js";
import { readVerifiedTerminalTranscript } from "./terminal-skill-transcript.js";

/** What one agent turn said and showed, read from its own verified transcript range. */
export interface AgentMemoryTurnRead {
  prompt: string;
  reply: string;
  evidence: AgentMemoryTurnEvidence;
  /** Plan items the turn named and that closed `done` within its span. */
  closedPlanItems: { itemId: string; title: string }[];
}

const TEXT_LIMIT_BYTES = 16 * 1024;
const COMMIT_LIMIT = 32;

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** The turn's first prompt: a user message's text, never a tool result. */
function promptText(entries: readonly Record<string, unknown>[]): string {
  for (const entry of entries) {
    const payload = object(entry.payload);
    const message = object(entry.message);
    const user = entry.type === "user" || payload.role === "user";
    if (!user) continue;
    const content = message.content ?? payload.content;
    if (typeof content === "string" && content.trim() !== "") return content;
    if (!Array.isArray(content)) continue;
    const text = content
      .map(object)
      .filter((block) => block.type === "text" || block.type === "input_text")
      .map((block) => String(block.text ?? ""))
      .join("\n");
    if (text.trim() !== "") return text;
  }
  return "";
}

/** The commits from `before` to `after`, newest first and bounded; none when either is unknown. */
function turnCommits(root: string, turn: QueuedAgentMemoryTurn): Promise<string[]> {
  const { revisionBefore: before, revisionAfter: after } = turn;
  if (before === null || after === null || before === after) return Promise.resolve([]);
  return new Promise((resolveRun) => {
    execFile(
      "git",
      ["rev-list", `--max-count=${COMMIT_LIMIT}`, `${before}..${after}`],
      { cwd: root, timeout: 10_000 },
      (error, out) =>
        resolveRun(
          error === null ? out.split("\n").filter((line) => /^[a-f0-9]{40}$/u.test(line)) : [],
        ),
    );
  });
}

/** Plan items the turn named that closed `done` between its prompt and its `Stop`. */
function closedInTurn(
  ledger: PlanLedger,
  named: ReadonlySet<string>,
  turn: QueuedAgentMemoryTurn,
): AgentMemoryTurnRead["closedPlanItems"] {
  const started = Date.parse(turn.startedAt);
  const ended = Date.parse(turn.enqueuedAt);
  return [...ledger.items.values()]
    .filter((item) => {
      if (item.state !== "done" || item.closed === null) return false;
      const closedAt = Date.parse(item.closed.closedAt);
      return named.has(item.itemId) && closedAt >= started && closedAt <= ended;
    })
    .map((item) => ({ itemId: item.itemId, title: item.title }));
}

/**
 * Reads `turn` from its transcript; null when the range cannot be verified, so nothing is guessed
 * from a transcript that moved. Text is sanitized and bounded before any provider sees it.
 */
export async function readAgentMemoryTurn(input: {
  root: string;
  turn: QueuedAgentMemoryTurn;
  repository: string | null;
  planLedger: PlanLedger;
}): Promise<AgentMemoryTurnRead | null> {
  const { turn } = input;
  const transcript = await readVerifiedTerminalTranscript({
    provider: turn.provider,
    providerSessionDigest: turn.providerSessionDigest,
    providerTurnDigest: null,
    contextEventId: turn.contextEventId,
    turnEventId: turn.contextEventId,
    start: turn.start,
    end: turn.end,
    enqueuedAt: turn.enqueuedAt,
    repositoryRevision: turn.revisionAfter,
  });
  if (transcript.status !== "observed") return null;
  const reply = extractPracticeSteps(transcript.entries, input.root).reply;
  const prompt = boundedUtf8Tail(
    sanitizePracticeText(promptText(transcript.entries)),
    TEXT_LIMIT_BYTES,
  );
  const anchors = findAnchors(`${prompt}\n\n${reply}`, input.repository ?? "");
  // A plan item the turn named by a prefix counts only when the prefix names exactly one item.
  const ids = [...input.planLedger.items.keys()];
  const named = new Set(
    anchors.flatMap((anchor) => {
      if (anchor.kind !== "plan_item") return [];
      const matches = ids.filter((id) => id.startsWith(anchor.itemId));
      return matches.length === 1 ? matches : [];
    }),
  );
  return {
    prompt,
    reply,
    closedPlanItems: closedInTurn(input.planLedger, named, turn),
    evidence: {
      commits: (await turnCommits(input.root, turn)).map((sha) => `commit:${sha}`),
      pullRequests: anchors.flatMap((anchor) =>
        anchor.kind === "pull_request" && anchor.bare !== true && input.repository !== null
          ? [`pr:${anchor.repository}#${anchor.number}`]
          : [],
      ),
      planItems: [...named].map((itemId) => `plan:${itemId}`),
      tags: anchors.flatMap((anchor) => (anchor.kind === "tag" ? [`tag:${anchor.name}`] : [])),
    },
  };
}
