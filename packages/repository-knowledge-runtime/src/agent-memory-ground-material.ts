import {
  agentMemoryGroundLinesSince,
  agentMemoryGroundNames,
  agentMemoryGroundWork,
  agentMemoryWrittenAt,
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

/** What a judgment of `stored` is shown: its text, and what it rests on as that stands now. */
export async function memoryGroundMaterial(
  root: string,
  tree: GroundTree,
  findWork: FindWork,
  { entry }: StoredAgentMemory,
): Promise<AgentMemoryGroundMaterial> {
  const writtenAt = agentMemoryWrittenAt(entry);
  const names = agentMemoryGroundNames(entry.text);
  const marked = entry.outdatedParts ?? [];
  const paths = entry.scope.paths.slice(0, MOST_FILES);
  const texts = await tree.read(paths);
  // Null before the branch's first commit, when nothing tells a line that came since from an older.
  const written = await textsWhenWritten(root, tree.tip, writtenAt, paths);
  const files: AgentMemoryGroundFileNow[] = [];
  let left = LINES_CHARACTERS;
  for (const [index, path] of paths.entries()) {
    // An even part of what is left, so the first file cannot take the room of the others.
    const lines =
      written === null
        ? []
        : agentMemoryGroundLinesSince(
            written.get(path) ?? "",
            texts.get(path) ?? "",
            names,
            marked.length > 0,
          );
    const linesSince = within(lines, Math.floor(left / (paths.length - index)));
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
