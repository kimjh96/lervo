// A loop the exchange stopped (Lervo ADE rooms, "Bounds"): who decides it, the one turn that tells
// them what the loop is stuck on, and the line with which they let it go on.
import type { RoomTurn } from "./room-envelope.js";
import type { TeamAgent } from "./workspace-participants.js";

/** The line a decider writes, on a line of its own, to let a stopped loop go on. */
export const RESUME_MARKER = "lervo: resume exchange";
const RESUME_LINE = /^[ \t]*lervo:[ \t]*resume exchange[ \t]*\.?[ \t]*$/imu;
const FENCE = /```[\s\S]*?(?:```|$)/gu;
const INLINE_CODE = /`[^`\n]*`/gu;
const ANCHORS = [
  /(?<![\w/])#\d{1,6}\b/gu,
  /\bpli_[a-f0-9]{6,}\b/gu,
  /(?<![\w@])(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z]{1,5}\b(?::\d+)?/gu,
];
const ANCHOR_LIMIT = 6;
const QUOTED_TURNS = 4;
const QUOTED_CHARACTERS = 200;

/** Whether `text` holds the resume line outside code. */
export function asksResume(text: string): boolean {
  return RESUME_LINE.test(text.replace(FENCE, ""));
}

/** The pull requests, plan items, and files a message names, outside code. */
export function anchorsIn(text: string): string[] {
  const prose = text.replace(FENCE, "").replace(INLINE_CODE, "");
  const found = ANCHORS.flatMap((pattern) => [...prose.matchAll(pattern)].map((m) => m[0]));
  return [...new Set(found)].slice(0, ANCHOR_LIMIT);
}

const PRODUCT_OWNER = /^product[ -]?owner$/iu;

/**
 * Who decides a stopped loop, and who hears of it. With a product owner hired, only it resumes
 * the loop, even from inside it: it is the role that decides. Without one, the conversation's lead
 * resumes it, and the loop is Lervo debt. A lead inside the loop resumes it too when no one else
 * can, since a loop guard never waits on the owner (AGENTS.md invariant 10); that resume is kept
 * as Lervo debt as well. The deciders and the lead get the summary.
 */
export function loopDeciders(
  team: readonly TeamAgent[],
  leadAgentId: string | undefined,
): { deciders: string[]; informed: string[]; noProductOwner: boolean } {
  const owner = team.find((agent) => PRODUCT_OWNER.test(agent.roleName.trim()));
  const lead = team.find((agent) => agent.agentId === leadAgentId)?.agentId;
  const deciders = owner !== undefined ? [owner.agentId] : lead !== undefined ? [lead] : [];
  const informed = [...new Set([...deciders, ...(lead === undefined ? [] : [lead])])];
  return { deciders, informed, noProductOwner: owner === undefined };
}

export interface LoopSummary {
  readonly reason: "loop" | "depth";
  /** The display names of the loop's agents. */
  readonly agents: readonly string[];
  readonly turns: number;
  readonly limit: number;
  readonly sinceMs: number;
  readonly anchors: readonly string[];
  readonly recent: readonly RoomTurn[];
  readonly waiting: number;
  /** The evidence sources that could not be read, which counted as no progress. */
  readonly unread: readonly string[];
  readonly noProductOwner: boolean;
  /** Whether the reader may resume the loop, or only the owner's turn can. */
  readonly resumes?: boolean;
  /** The reader is the loop's own lead and no product owner is hired. */
  readonly fromInside?: boolean;
}

const time = (ms: number): string => `${new Date(ms).toISOString().slice(11, 19)}Z`;

function quoted(turn: RoomTurn): string {
  const flat = turn.text.replace(/\s+/gu, " ").trim();
  const cut = flat.length > QUOTED_CHARACTERS ? `${flat.slice(0, QUOTED_CHARACTERS)}…` : flat;
  return `- ${turn.speaker}: "${cut}"`;
}

/** The message of the one turn a stopped loop's decider receives, to act on it in that turn. */
export function loopSummaryMessage(summary: LoopSummary): string {
  const agents = summary.agents.join(", ");
  const why =
    summary.reason === "depth"
      ? `${agents} reached a chain of ${summary.limit} turns since the last owner turn, event, or resume.`
      : `${agents} exchanged ${summary.turns} messages since ${time(summary.sinceMs)} with no evidence of progress: no commit, push, pull request created or merged, commitment change, or change to a plan item they named.`;
  const unread =
    summary.unread.length === 0
      ? []
      : [
          `Lervo could not read ${summary.unread.join(", ")}, so those counted as no progress. Check them before you decide.`,
        ];
  const stuck =
    summary.anchors.length === 0
      ? "They named no pull request, plan item, or file."
      : `They are stuck on: ${summary.anchors.join(", ")}.`;
  const recent = summary.recent.slice(-QUOTED_TURNS);
  return [
    `Lervo stopped a loop in this conversation. ${why}`,
    ...unread,
    stuck,
    `${summary.waiting} ${summary.waiting === 1 ? "message" : "messages"} between them ${summary.waiting === 1 ? "is" : "are"} held, not dropped. Other agents and conversations go on.`,
    ...(recent.length === 0 ? [] : ["Last turns:", ...recent.map(quoted)]),
    summary.resumes === false
      ? "No product owner is hired and the conversation has no lead, so only the owner's next turn resumes this loop; Lervo records it as its debt. Say what you need decided."
      : `Decide in this turn: give the decision, or hand the open question to whoever should take it. To let them go on, write the line \`${RESUME_MARKER}\` and mention who continues; the held messages then go out. The owner's next turn also resumes it.`,
    ...(summary.noProductOwner && summary.resumes !== false
      ? [
          summary.fromInside === true
            ? "No product owner is hired and you are in this loop, so you decide it yourself as the lead; Lervo records the loop, and your resume, as its debt."
            : "No product owner is hired, so you decide as the lead, and Lervo records the loop as its debt.",
        ]
      : []),
  ].join("\n");
}
