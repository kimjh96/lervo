// What the old records become (ADR-0700, "Moving old records"): commitments an agent recorded or an
// AI guessed, and answers agents owed. Every new ID comes from the old record's ID, so moving twice
// is the same. Nothing here calls an agent: a moved record is shown, and waits.
import { inOneOrder } from "@lervo/name-order-contract";

import type { AgentMemoryEntry } from "./agent-memory-entry.js";
import type { AgentMemoryWait } from "./agent-memory-wait.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { FRESH } from "./work-record-draft.js";
import {
  OWNER,
  sameAgent,
  type WorkAgent,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";

export interface OldCommitment {
  /** The memory item that holds it, which stays in the knowledge store. */
  readonly itemId: string;
  readonly entry: AgentMemoryEntry;
}

export interface OldOwedAnswer {
  readonly workspaceId: string;
  /** The agent that owes the answer, and the one that waits for it. */
  readonly agentId: string;
  readonly waiting: string;
  readonly atMs: number;
}

/** An old record that could not be read, and its conversation when that could. */
export interface OldUnreadable {
  readonly id: string;
  readonly workspaceId: string | null;
}

export interface OldRecords {
  readonly commitments: readonly OldCommitment[];
  readonly owedAnswers: readonly OldOwedAnswer[];
  readonly unreadable: readonly OldUnreadable[];
}

/** Who leads a conversation, and what an agent is called. */
export interface AdoptionDirectory {
  leadOf(workspaceId: string): WorkAgent | null;
  /** The lead that takes what names no conversation, or null when there is none. */
  readonly fallbackLead: WorkAgent | null;
  nameOf(agentId: string): string;
  /** The agent a provider session ran as, by the session's digest, or null when that is not known. */
  agentOfSession(digest: string): string | null;
}

/** One old record and what it becomes: a work record, or a plan item nobody works on. */
export interface Adopted {
  readonly kind: "commitments" | "guesses" | "owedAnswers" | "unreadable";
  /** The old records this one stands for; a commitment half handed over is two. */
  readonly from: readonly string[];
  readonly itemId: string;
  readonly title: string;
  readonly record: WorkRecord | null;
}

export type AdoptionCounts = Record<Adopted["kind"], number>;

export interface Adoption {
  readonly items: readonly Adopted[];
  readonly read: AdoptionCounts;
}

const LINE = 240;

function line(text: string): string {
  const flat = [...text.replace(/\s+/gu, " ").trim()];
  return flat.length <= LINE ? flat.join("") : `${flat.slice(0, LINE - 1).join("")}…`;
}

export function adoptedItemId(kind: Adopted["kind"], oldId: string): string {
  return `pli_${sha256(canonicalJson({ adopted: kind, from: oldId })).slice(7, 31)}`;
}

export function owedAnswerId(owed: OldOwedAnswer): string {
  return `${owed.workspaceId}/${owed.agentId}/${owed.waiting}/${owed.atMs}`;
}

export function adoptionCounts(items: readonly Pick<Adopted, "kind" | "from">[]): AdoptionCounts {
  const counts: AdoptionCounts = { commitments: 0, guesses: 0, owedAnswers: 0, unreadable: 0 };
  for (const item of items) counts[item.kind] += item.from.length;
  return counts;
}

function waitText(wait: AgentMemoryWait | null | undefined): string {
  if (wait == null) return "";
  const { event, anchor, fromAgentId } = wait;
  const on =
    anchor === null
      ? (fromAgentId ?? "")
      : anchor.kind === "pull_request"
        ? `${anchor.repository}#${anchor.number}`
        : anchor.kind === "tag"
          ? anchor.name
          : anchor.kind;
  return ` It waited for ${event}${on === "" ? "" : ` of ${on}`}, which nothing checks now.`;
}

/** When it is finished, and where its whole text still is; the text is shortened, never the place. */
function doneWhen(entry: AgentMemoryEntry): string {
  const place = ` Whole text: lervo agent memory show ${entry.subject}.`;
  const ends = entry.closesOn.map((anchor) => {
    switch (anchor.kind) {
      case "plan_item":
        return `plan item ${anchor.itemId} is done`;
      case "tag":
        return `tag ${anchor.name} exists`;
      case "pull_request":
        return `${anchor.repository}#${anchor.number} is merged`;
      case "file":
        return `${anchor.path} is as named`;
    }
  });
  const said = `${ends.length === 0 ? "Its agent says it is done." : `${ends.join(", ")}.`}${waitText(entry.waitsOn)}`;
  const room = LINE - [...place].length;
  const flat = [...said];
  return line(`${flat.length <= room ? said : `${flat.slice(0, room - 1).join("")}…`}${place}`);
}

function record(input: {
  itemId: string;
  title: string;
  doneWhen: string;
  requester: WorkParty;
  worker: WorkAgent;
  with: WorkParty;
  createdAt: string;
}): WorkRecord {
  return {
    ...input,
    revision: 1,
    parentId: null,
    after: [],
    state: "open",
    result: null,
    ...FRESH,
    question: false,
    urgent: false,
    stopped: null,
    reviews: null,
    verdicts: [],
    // No revision calls anyone: the record shows with its agent's next turn.
    callRevision: 0,
  };
}

/** A commitment its agent recorded: its own work, asked for by the conversation's lead. */
function fromCommitment(
  { itemId: oldId, entry }: OldCommitment,
  from: readonly string[],
  directory: AdoptionDirectory,
): Adopted {
  const itemId = adoptedItemId("commitments", oldId);
  const base = { kind: "commitments", from, itemId } as const;
  if (entry.workspaceId === null) {
    const title = line(`${directory.nameOf(entry.agentId)}, in no conversation: ${entry.text}`);
    return { ...base, title, record: null };
  }
  const title = line(entry.text);
  const worker: WorkAgent = {
    kind: "agent",
    agentId: entry.agentId,
    workspaceId: entry.workspaceId,
  };
  const lead = directory.leadOf(entry.workspaceId);
  // The lead's own work was asked for by the owner, and it is the lead's move either way.
  const own = lead !== null && sameAgent(lead, worker);
  return {
    ...base,
    title,
    record: record({
      itemId,
      title,
      doneWhen: doneWhen(entry),
      requester: lead === null || own ? OWNER : lead,
      worker,
      with: lead === null ? OWNER : own ? worker : lead,
      createdAt: entry.recordedAt,
    }),
  };
}

function fromGuess({ itemId: oldId, entry }: OldCommitment): Adopted {
  return {
    kind: "guesses",
    from: [oldId],
    itemId: adoptedItemId("guesses", oldId),
    title: line(`Guessed by AI, never promised: ${entry.text}`),
    record: null,
  };
}

function fromOwed(owed: OldOwedAnswer, directory: AdoptionDirectory): Adopted {
  const id = owedAnswerId(owed);
  const itemId = adoptedItemId("owedAnswers", id);
  const title = line(`Answer ${directory.nameOf(owed.waiting)}`);
  const party = (agentId: string): WorkAgent => ({
    kind: "agent",
    agentId,
    workspaceId: owed.workspaceId,
  });
  const worker = party(owed.agentId);
  return {
    kind: "owedAnswers",
    from: [id],
    itemId,
    title,
    record: record({
      itemId,
      title,
      doneWhen: line(
        `${directory.nameOf(owed.waiting)} has the answer it asked for in this conversation, or no longer needs it.`,
      ),
      requester: party(owed.waiting),
      worker,
      with: worker,
      createdAt: new Date(owed.atMs).toISOString(),
    }),
  };
}

function fromUnreadable(old: OldUnreadable, directory: AdoptionDirectory, now: string): Adopted {
  const itemId = adoptedItemId("unreadable", old.id);
  const title = line(`An old record could not be read: ${old.id}`);
  const lead =
    (old.workspaceId === null ? null : directory.leadOf(old.workspaceId)) ?? directory.fallbackLead;
  return {
    kind: "unreadable",
    from: [old.id],
    itemId,
    title,
    record:
      lead === null
        ? null
        : record({
            itemId,
            title,
            doneWhen: "Somebody looked at it and said what it was, or that nothing can be read.",
            requester: OWNER,
            worker: lead,
            with: lead,
            createdAt: now,
          }),
  };
}

const same = (left: AgentMemoryEntry, right: AgentMemoryEntry): boolean =>
  left.workspaceId === right.workspaceId &&
  left.subject === right.subject &&
  left.text === right.text &&
  canonicalJson(left.closesOn) === canonicalJson(right.closesOn) &&
  canonicalJson(left.waitsOn ?? null) === canonicalJson(right.waitsOn ?? null);

/**
 * A commitment half handed over is held by two agents. The receiver's was written from the giver's
 * session, which tells it from two agents' own commitments that say the same; those stay two.
 */
function handOvers(
  commitments: readonly OldCommitment[],
  directory: AdoptionDirectory,
): Map<string, readonly string[]> {
  const kept = new Map<string, readonly string[]>();
  const ordered = [...commitments].sort(
    (left, right) =>
      inOneOrder(right.entry.recordedAt, left.entry.recordedAt) ||
      inOneOrder(right.itemId, left.itemId),
  );
  const taken = new Set<string>();
  for (const commitment of ordered) {
    if (taken.has(commitment.itemId)) continue;
    const { sessionDigest } = commitment.entry.source;
    const writer = sessionDigest === null ? null : directory.agentOfSession(sessionDigest);
    const givers = ordered.filter(
      (other) =>
        other.itemId !== commitment.itemId &&
        !taken.has(other.itemId) &&
        other.entry.agentId !== commitment.entry.agentId &&
        other.entry.agentId === writer &&
        same(other.entry, commitment.entry),
    );
    for (const item of [commitment, ...givers]) taken.add(item.itemId);
    kept.set(commitment.itemId, [commitment.itemId, ...givers.map(({ itemId }) => itemId)]);
  }
  return kept;
}

/** What every old record becomes, each exactly once. */
export function adoptOldRecords(
  old: OldRecords,
  directory: AdoptionDirectory,
  now: string,
): Adoption {
  const guessed = old.commitments.filter(({ entry }) => entry.source.origin === "turn_capture");
  const recorded = old.commitments.filter(({ entry }) => entry.source.origin !== "turn_capture");
  const handed = handOvers(recorded, directory);
  const items = [
    ...recorded.flatMap((commitment) => {
      const from = handed.get(commitment.itemId);
      return from === undefined ? [] : [fromCommitment(commitment, from, directory)];
    }),
    ...guessed.map(fromGuess),
    ...old.owedAnswers.map((owed) => fromOwed(owed, directory)),
    ...old.unreadable.map((item) => fromUnreadable(item, directory, now)),
  ];
  return {
    items,
    read: {
      commitments: recorded.length,
      guesses: guessed.length,
      owedAnswers: old.owedAnswers.length,
      unreadable: old.unreadable.length,
    },
  };
}
