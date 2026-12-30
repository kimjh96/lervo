import {
  agentMemoryGroundLinesSince,
  agentMemoryGroundNames,
  agentMemoryGroundPaths,
  agentMemoryGroundWork,
  agentMemoryWrittenAt,
  type AgentMemoryEntry,
  type AgentMemoryGroundFileNow,
  type AgentMemoryGroundMaterial,
} from "@lervo/repository-knowledge";

import { git } from "./agent-memory-git.js";
import type { FindWork } from "./agent-memory-ground-track.js";
import { tipsSince, type GroundTree } from "./agent-memory-ground-tree.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";
import { readGitObjects } from "./git-object-batch.js";

/** What one call carries of an entry's ground; a lesson rests on few things, or on none of them. */
const MOST_FILES = 6;
const MOST_WORK = 5;
const MOST_CHANGES = 8;
const LINES_CHARACTERS = 7_000;
const LINE_CHARACTERS = 200;
const WORK_CHARACTERS = 300;

/** The first of `lines` that fit in `budget` characters. */
function within(lines: readonly string[], budget: number): string[] {
  const out: string[] = [];
  let left = budget;
  for (const line of lines.map((text) => text.slice(0, LINE_CHARACTERS))) {
    left -= line.length;
    if (left < 0) break;
    out.push(line);
  }
  return out;
}

/** The texts of `paths` on the branch when an entry was written; one it did not hold is absent. */
async function textsWhenWritten(root: string, tip: string, at: string, paths: readonly string[]) {
  const written = (await tipsSince(root, tip, at))(at);
  if (written === null) return null;
  const texts = await readGitObjects(
    root,
    paths.map((path) => `${written}:${path}`),
  );
  return new Map(paths.map((path) => [path, texts.get(`${written}:${path}`)]));
}

async function changesSince(root: string, tip: string, path: string, since: string) {
  const log = await git(root, [
    "log",
    "--format=%cs %s",
    `--max-count=${MOST_CHANGES}`,
    `--since=${since}`,
    tip,
    "--",
    path,
  ]);
  if (!log.ok) throw new Error("agent_memory_ground_log_unread");
  return log.out
    .split("\n")
    .flatMap((line) => (line === "" ? [] : [line.slice(0, LINE_CHARACTERS)]));
}

/**
 * The files of `entry` a judgment is shown, each with its lines around the entry's names. A lesson
 * may be about hundreds of files, so those where such a line came or went take the room first.
 */
async function linesNow(
  root: string,
  tree: GroundTree,
  entry: AgentMemoryEntry,
): Promise<Map<string, string[]>> {
  const paths = agentMemoryGroundPaths(entry);
  const names = agentMemoryGroundNames(entry.text);
  const marked = (entry.outdatedParts ?? []).length > 0;
  const [texts, written] = await Promise.all([
    tree.read(paths),
    // Null before the branch's first commit, when nothing tells a new line from an older one.
    textsWhenWritten(root, tree.tip, agentMemoryWrittenAt(entry), paths),
  ]);
  if (written === null) return new Map(paths.slice(0, MOST_FILES).map((path) => [path, []]));
  const moved: [string, string[]][] = [];
  const stood: [string, string[]][] = [];
  for (const path of paths) {
    const now = texts.get(path) ?? "";
    const before = written.get(path) ?? "";
    const since = agentMemoryGroundLinesSince(before, now, names);
    if (since.length > 0) moved.push([path, since]);
    else stood.push([path, agentMemoryGroundLinesSince(before, now, names, marked)]);
  }
  return new Map([...moved, ...stood].slice(0, MOST_FILES));
}

/** What a judgment of `stored` is shown: its text, and what it rests on as that stands now. */
export async function memoryGroundMaterial(
  root: string,
  tree: GroundTree,
  findWork: FindWork,
  { entry }: StoredAgentMemory,
): Promise<AgentMemoryGroundMaterial> {
  const writtenAt = agentMemoryWrittenAt(entry);
  const marked = entry.outdatedParts ?? [];
  const looked = await linesNow(root, tree, entry);
  const paths = [...looked.keys()];
  const files: AgentMemoryGroundFileNow[] = [];
  let left = LINES_CHARACTERS;
  for (const [index, path] of paths.entries()) {
    // An even part of what is left, so the first file cannot take the room of the others.
    const linesSince = within(looked.get(path)!, Math.floor(left / (paths.length - index)));
    left -= linesSince.reduce((sum, line) => sum + line.length, 0);
    files.push({
      path,
      exists: tree.named(path).length > 0,
      changesSince: await changesSince(root, tree.tip, path, writtenAt),
      linesSince,
    });
  }
  return {
    lesson: {
      kind: entry.kind,
      subject: entry.subject,
      writtenAt,
      text: entry.text,
      ...(marked.length === 0
        ? {}
        : { marked: marked.map(({ words, shown }) => ({ words, shown })) }),
    },
    work: agentMemoryGroundWork(entry)
      .slice(0, MOST_WORK)
      .map((name) => {
        const record = findWork(name);
        return {
          id: record?.itemId ?? name,
          state: record?.state ?? null,
          title: record?.title.slice(0, WORK_CHARACTERS) ?? "",
          finishedWhen: record?.doneWhen.slice(0, WORK_CHARACTERS) ?? "",
        };
      }),
    files,
  };
}
