import {
  AGENT_MEMORY_WORK_REFERENCE_CHARACTERS,
  agentMemoryGroundLines,
  agentMemoryGroundNames,
  agentMemoryGroundWork,
  sha256,
  type AgentMemoryEntry,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import type { MemoryGround, MemoryGroundState } from "./agent-memory-ground-state.js";
import {
  changedFiles,
  filesChangedBetween,
  filesChangedSince,
  type ChangedFiles,
  type GroundTree,
} from "./agent-memory-ground-tree.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";

/**
 * ADR-1071: notices when the ground of an entry moved. A program can tell that the lines an entry is
 * about, or the state of the work it names, are not what they were; it cannot tell what that means
 * for the entry, so all it does here is open the entry for a judgment.
 */

/** Finds the record an entry names, whole or by the start of its ID; null when that is not one. */
export type FindWork = (reference: string) => WorkRecord | null;

export function findWorkIn(ledger: WorkLedger): FindWork {
  const byPrefix = new Map<string, WorkRecord[]>();
  for (const [itemId, record] of ledger.records) {
    const prefix = itemId.slice(0, AGENT_MEMORY_WORK_REFERENCE_CHARACTERS);
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), record]);
  }
  return (reference) => {
    const like = (
      byPrefix.get(reference.slice(0, AGENT_MEMORY_WORK_REFERENCE_CHARACTERS)) ?? []
    ).filter(({ itemId }) => itemId.startsWith(reference));
    return like.length === 1 ? like[0]! : null;
  };
}

const ended = (record: WorkRecord | null) =>
  record !== null && (record.state === "done" || record.state === "cancelled");

const digest = (value: unknown) => sha256(JSON.stringify(value));

function wordsOf({ text, scope }: AgentMemoryEntry): string {
  return digest([text, scope.paths]);
}

function workGround(entry: AgentMemoryEntry, findWork: FindWork): string {
  return digest(agentMemoryGroundWork(entry).map((name) => [name, ended(findWork(name))]));
}

function filesGround(
  entry: AgentMemoryEntry,
  tree: GroundTree,
  texts: ReadonlyMap<string, string>,
): Pick<MemoryGround, "files" | "coarse"> {
  const { paths } = entry.scope;
  const names = agentMemoryGroundNames(entry.text);
  const lines = paths.map((path) => {
    const text = texts.get(path)?.split("\n") ?? [];
    return agentMemoryGroundLines(text, names).map((index) => text[index]!.trim());
  });
  const coarse = lines.every((found) => found.length === 0);
  const bytes = () =>
    paths.map((path) => [path, tree.named(path).map((file) => [file, tree.blobs.get(file)])]);
  const named = () => paths.map((path, index) => [path, tree.blobs.has(path), lines[index]]);
  return { files: digest(coarse ? bytes() : named()), coarse };
}

/** Whether what an entry seen for the first time rests on moved after it was written. */
function movedSinceWritten(
  entry: AgentMemoryEntry,
  changed: ChangedFiles,
  findWork: FindWork,
): boolean {
  if (agentMemoryGroundWork(entry).some((name) => ended(findWork(name)))) return true;
  const written = Date.parse(entry.recordedAt);
  return entry.scope.paths.some((path) => (changed.lastUnder(path) ?? 0) > written);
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
  const fresh = new Set(
    entries.filter(({ itemId, entry }) => state.items[itemId]?.words !== wordsOf(entry)),
  );
  const none = changedFiles([]);
  // Null when the last look cannot be compared with this one, so every file is read again.
  const changed =
    state.tip === null || state.tip === tree.tip
      ? none
      : await filesChangedBetween(root, state.tip, tree.tip);
  const look = new Set(
    entries.filter(
      (stored) =>
        changed === null ||
        fresh.has(stored) ||
        stored.entry.scope.paths.some((path) => changed.lastUnder(path) !== null),
    ),
  );
  const texts = await tree.read([...new Set([...look].flatMap(({ entry }) => entry.scope.paths))]);
  const oldest = [...fresh].map(({ entry }) => entry.recordedAt).sort()[0];
  const since = oldest === undefined ? none : await filesChangedSince(root, tree.tip, oldest);
  const items: MemoryGroundState["items"] = {};
  for (const stored of entries) {
    const { itemId, entry } = stored;
    const work = workGround(entry, findWork);
    if (fresh.has(stored)) {
      const words = wordsOf(entry);
      const overruled = state.rested[itemId] === words;
      delete state.rested[itemId];
      items[itemId] = {
        words,
        ground: { work, ...filesGround(entry, tree, texts) },
        open: !overruled && movedSinceWritten(entry, since, findWork),
      };
      continue;
    }
    const kept = state.items[itemId]!;
    const files = look.has(stored) ? filesGround(entry, tree, texts) : kept.ground;
    const ground = { work, files: files.files, coarse: files.coarse };
    // What an earlier judgment or failure said was about other ground.
    items[itemId] =
      kept.ground.work === work && kept.ground.files === files.files
        ? kept
        : {
            words: kept.words,
            ground,
            open: true,
            ...(kept.judgedAt === undefined ? {} : { judgedAt: kept.judgedAt }),
          };
  }
  state.items = items;
  state.tip = tree.tip;
}
