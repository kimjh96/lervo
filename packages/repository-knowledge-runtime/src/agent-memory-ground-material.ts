import {
  agentMemoryGroundLines,
  agentMemoryGroundNames,
  agentMemoryGroundWork,
  type AgentMemoryGroundFileNow,
  type AgentMemoryGroundMaterial,
} from "@lervo/repository-knowledge";

import { git } from "./agent-memory-git.js";
import type { FindWork } from "./agent-memory-ground-track.js";
import type { GroundTree } from "./agent-memory-ground-tree.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";

/** What one call carries of an entry's ground; a lesson rests on few things, or on none of them. */
const MOST_FILES = 6;
const MOST_WORK = 5;
const MOST_CHANGES = 8;
const LINES_CHARACTERS = 7_000;
const LINE_CHARACTERS = 200;
const WORK_CHARACTERS = 300;

/** The lines that carry a name and those around them, within `budget` characters. */
function excerpt(text: string, names: readonly string[], budget: number): string[] {
  const lines = text.split("\n");
  const out: string[] = [];
  let left = budget;
  let previous: number | null = null;
  for (const index of agentMemoryGroundLines(lines, names)) {
    const line = lines[index]!.slice(0, LINE_CHARACTERS);
    left -= line.length;
    if (left < 0) break;
    if (previous !== null && index > previous + 1) out.push("…");
    out.push(line);
    previous = index;
  }
  return out;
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
  const names = agentMemoryGroundNames(entry.text);
  const paths = entry.scope.paths.slice(0, MOST_FILES);
  const texts = await tree.read(paths);
  const files: AgentMemoryGroundFileNow[] = [];
  let left = LINES_CHARACTERS;
  for (const [index, path] of paths.entries()) {
    // An even part of what is left, so the first file cannot take the room of the others.
    const linesNow = excerpt(
      texts.get(path) ?? "",
      names,
      Math.floor(left / (paths.length - index)),
    );
    left -= linesNow.reduce((sum, line) => sum + line.length, 0);
    files.push({
      path,
      exists: tree.named(path).length > 0,
      changesSince: await changesSince(root, tree.tip, path, entry.recordedAt),
      linesNow,
    });
  }
  return {
    lesson: {
      kind: entry.kind,
      subject: entry.subject,
      writtenAt: entry.recordedAt,
      text: entry.text,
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
