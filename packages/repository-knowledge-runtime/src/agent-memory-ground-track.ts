import { inOneOrder } from "@lervo/name-order-contract";
import {
  agentMemoryGroundLines,
  agentMemoryGroundNames,
  agentMemoryGroundPaths,
  agentMemoryGroundWork,
  agentMemoryWrittenAt,
  sha256,
  type AgentMemoryEntry,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import type { MemoryGround, MemoryGroundState } from "./agent-memory-ground-state.js";
import { filesChangedBetween, tipsSince, type GroundTree } from "./agent-memory-ground-tree.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";
import { readGitObjects } from "./git-object-batch.js";

/**
 * ADR-1071: notices when the ground of an entry moved. A program can tell that the lines an entry is
 * about, or the state of the work it names, are not what they were; it cannot tell what that means
 * for the entry, so all it does here is open the entry for a judgment.
 */

/** Finds the record an entry names, whole or by the start of its ID; null when that is not one. */
export type FindWork = (reference: string) => WorkRecord | null;

/**
 * Looks records up in `ledger` by key, each name once, so a pass reads the records its entries name
 * and no others, however many work has left.
 */
export function findWorkIn(ledger: Pick<WorkLedger, "records">): FindWork {
  const found = new Map<string, WorkRecord | null>();
  const look = (reference: string): WorkRecord | null => {
    const like = ledger.records.prefixed(reference);
    return like.length === 1 ? like[0]![1] : null;
  };
  return (reference) => {
    let record = found.get(reference);
    if (record === undefined) found.set(reference, (record = look(reference)));
    return record;
  };
}

const ended = (record: WorkRecord | null) =>
  record !== null && (record.state === "done" || record.state === "cancelled");

const digest = (value: unknown) => sha256(JSON.stringify(value));

function wordsOf(entry: AgentMemoryEntry): string {
  return digest([entry.text, agentMemoryGroundPaths(entry)]);
}

function workGround(entry: AgentMemoryEntry, findWork: FindWork): string {
  return digest(agentMemoryGroundWork(entry).map((name) => [name, ended(findWork(name))]));
}

/** The lines of its files around the names an entry uses, by the texts of those files. */
function linesGround(
  entry: AgentMemoryEntry,
  textOf: (path: string) => string | undefined,
): MemoryGround["lines"] {
  const names = agentMemoryGroundNames(entry.text);
  const found = agentMemoryGroundPaths(entry).map((path) => {
    const lines = textOf(path)?.split("\n") ?? [];
    return agentMemoryGroundLines(lines, names).map((index) => lines[index]!.trim());
  });
  return found.every((lines) => lines.length === 0) ? null : digest(found);
}

/**
 * Whether lines that carried a name an entry uses are not what they were. Lines that first appear
 * are often the entry's own work landing, and they contradict nothing it could have read.
 */
const linesMoved = (before: MemoryGround["lines"], now: MemoryGround["lines"]) =>
  before !== null && before !== now;

/** Entries whose files are held at once, so a first look at thousands of them holds few texts. */
const READ_AT_ONCE = 20;

interface LinesSeen {
  now: MemoryGround["lines"];
  /** What the branch held when the entry was written; read only for one seen first. */
  written: MemoryGround["lines"];
}

/** The lines each of `look` rests on, by item ID, read a few entries at a time. */
async function readLines(
  root: string,
  tree: GroundTree,
  look: readonly StoredAgentMemory[],
  seenFirst: ReadonlySet<StoredAgentMemory>,
): Promise<Map<string, LinesSeen>> {
  const seen = new Map<string, LinesSeen>();
  const oldest = [...seenFirst].map(({ entry }) => agentMemoryWrittenAt(entry)).sort()[0];
  const tipAt = oldest === undefined ? () => null : await tipsSince(root, tree.tip, oldest);
  // Entries about one file are read together, so few files are read twice.
  const paths = ({ entry }: StoredAgentMemory) => agentMemoryGroundPaths(entry);
  const inOrder = [...look].sort((left, right) =>
    inOneOrder(paths(left)[0] ?? "", paths(right)[0] ?? ""),
  );
  for (let start = 0; start < inOrder.length; start += READ_AT_ONCE) {
    const part = inOrder.slice(start, start + READ_AT_ONCE).map((stored) => {
      const tip = seenFirst.has(stored) ? tipAt(agentMemoryWrittenAt(stored.entry)) : null;
      return { stored, thenName: (path: string) => (tip === null ? null : `${tip}:${path}`) };
    });
    const now = await tree.read([...new Set(part.flatMap(({ stored }) => paths(stored)))]);
    const names = part.flatMap(({ stored, thenName }) => paths(stored).map(thenName));
    const then = await readGitObjects(root, [...new Set(names.filter((name) => name !== null))]);
    for (const { stored, thenName } of part)
      seen.set(stored.itemId, {
        now: linesGround(stored.entry, (path) => now.get(path)),
        written: linesGround(stored.entry, (path) => then.get(thenName(path) ?? "")),
      });
  }
  return seen;
}

/**
 * Brings the state to `tree` and to the work records as they stand. Files are read only for entries
 * that are new here or that name a file changed since the last look, so the cost follows what
 * changed.
 */
export async function trackMemoryGround(input: {
  root: string;
  state: MemoryGroundState;
  /** The entries whose ground is followed; one that left them leaves the state. */
  entries: readonly StoredAgentMemory[];
  tree: GroundTree;
  findWork: FindWork;
}): Promise<void> {
  const { root, state, entries, tree, findWork } = input;
  const seenFirst = new Set(
    entries.filter(({ itemId, entry }) => state.items[itemId]?.words !== wordsOf(entry)),
  );
  // Null when the last look cannot be compared with this one, so every file is read again.
  const changed =
    state.tip === null || state.tip === tree.tip
      ? new Set<string>()
      : await filesChangedBetween(root, state.tip, tree.tip);
  const look = entries.filter(
    (stored) =>
      changed === null ||
      seenFirst.has(stored) ||
      agentMemoryGroundPaths(stored.entry).some((path) => changed.has(path)),
  );
  const lines = await readLines(root, tree, look, seenFirst);
  const items: MemoryGroundState["items"] = {};
  for (const stored of entries) {
    const { itemId, entry } = stored;
    const work = workGround(entry, findWork);
    const seen = lines.get(itemId);
    if (seenFirst.has(stored) && seen !== undefined) {
      const words = wordsOf(entry);
      const overruled = state.rested[itemId] === words;
      delete state.rested[itemId];
      const workEnded = agentMemoryGroundWork(entry).some((name) => ended(findWork(name)));
      const moved = workEnded ? "work" : linesMoved(seen.written, seen.now) ? "lines" : null;
      items[itemId] = { words, ground: { work, lines: seen.now }, moved: overruled ? null : moved };
      continue;
    }
    const kept = state.items[itemId]!;
    const ground = { work, lines: seen === undefined ? kept.ground.lines : seen.now };
    const workMoved = kept.ground.work !== work;
    if (!workMoved && !linesMoved(kept.ground.lines, ground.lines)) {
      items[itemId] = { ...kept, ground };
      continue;
    }
    // What an earlier judgment or failure said was about other ground.
    items[itemId] = {
      words: kept.words,
      ground,
      moved: workMoved || kept.moved === "work" ? "work" : "lines",
      ...(kept.judgedAt === undefined ? {} : { judgedAt: kept.judgedAt }),
    };
  }
  state.items = items;
  state.tip = tree.tip;
}
