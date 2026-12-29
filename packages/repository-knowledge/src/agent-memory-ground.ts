/**
 * What an agent's memory entry rests on, as far as a program can tell without reading its meaning
 * (ADR-1071): the work records it names, and the lines of its files around the names it uses.
 */
import type { AgentMemoryEntry } from "./agent-memory-entry.js";

const WORK_ID_PREFIX = "pli_";
const WORK_ID_DIGITS = 24;
const LEAST_WORK_DIGITS = 8;
/** How much of a record's ID every reference to it holds, so records can be found by it. */
export const AGENT_MEMORY_WORK_REFERENCE_CHARACTERS = WORK_ID_PREFIX.length + LEAST_WORK_DIGITS;
/** A work record as entries name it: whole, or by its first digits. */
const WORK_REFERENCE = new RegExp(
  `\\b${WORK_ID_PREFIX}[0-9a-f]{${LEAST_WORK_DIGITS},${WORK_ID_DIGITS}}\\b`,
  "gu",
);
/** A word with an inner capital, underscore, dot, or hyphen names something in code, not prose. */
const CODE_WORD = /[A-Za-z_][A-Za-z0-9_.-]*[A-Za-z0-9_]/gu;
const LEAST_NAME_CHARACTERS = 5;

/** The work records an entry names, in its evidence or its text, as it names them. */
export function agentMemoryGroundWork(entry: AgentMemoryEntry): string[] {
  const evidence = entry.source.evidence.flatMap((item) =>
    item.kind === "plan_item" ? [item.itemId] : [],
  );
  return [...new Set([...evidence, ...(entry.text.match(WORK_REFERENCE) ?? [])])].sort();
}

/**
 * The files whose lines an entry rests on: those its lesson is about when it names them (ADR-1074),
 * else its scope. A folder or a glob in a scope has no lines, so it alone never moves the ground.
 */
export function agentMemoryGroundPaths({ scope }: AgentMemoryEntry): readonly string[] {
  return scope.files ?? scope.paths;
}

/** The names of code an entry's text uses: identifiers, file names, commands. */
export function agentMemoryGroundNames(text: string): string[] {
  const words = text.replace(WORK_REFERENCE, " ").match(CODE_WORD) ?? [];
  return [
    ...new Set(
      words.filter(
        (word) => word.length >= LEAST_NAME_CHARACTERS && /[a-z][A-Z]|[_.-]/u.test(word),
      ),
    ),
  ].sort();
}

/** What a line says is often told by its neighbors, so these many on each side belong to it. */
const LINES_AROUND = 2;

/** The numbers, from 0, of the lines that carry one of `names` and of those around them, in order. */
export function agentMemoryGroundLines(
  lines: readonly string[],
  names: readonly string[],
): number[] {
  const shown = new Set<number>();
  for (const [index, line] of lines.entries()) {
    if (!names.some((name) => line.includes(name))) continue;
    const last = Math.min(index + LINES_AROUND, lines.length - 1);
    for (let near = Math.max(index - LINES_AROUND, 0); near <= last; near += 1) shown.add(near);
  }
  return [...shown].sort((left, right) => left - right);
}

/** How a line of a file stands to the moment an entry was written. */
export const AGENT_MEMORY_GROUND_LINE_MARK = { came: "+ ", gone: "- ", stood: "  " } as const;
/** Stands for the lines left out between two that are shown. */
const GAP = "…";

/**
 * The lines around `names`, each marked by whether it came or went since the entry was written, and
 * none when no such line did (ADR-1071). A line that stood there already is older than the entry, so
 * it cannot show the entry out of date: a lesson is mostly written before its own change lands.
 * With `evenUnmoved` they come also when none did, which can show that marked words are so again.
 */
export function agentMemoryGroundLinesSince(
  written: string,
  now: string,
  names: readonly string[],
  evenUnmoved = false,
): string[] {
  const { came, gone, stood } = AGENT_MEMORY_GROUND_LINE_MARK;
  const marked = (from: string, other: string, mark: string, all: boolean) => {
    const lines = from.split("\n");
    const held = new Set(other.split("\n").map((line) => line.trim()));
    const out: string[] = [];
    let previous: number | null = null;
    for (const index of agentMemoryGroundLines(lines, names)) {
      const line = lines[index]!;
      const moved = line.trim() !== "" && !held.has(line.trim());
      if (!moved && !all) continue;
      if (previous !== null && index > previous + 1) out.push(GAP);
      out.push(`${moved ? mark : stood}${line}`);
      previous = index;
    }
    return out;
  };
  const lines = marked(now, written, came, true);
  const left = marked(written, now, gone, false);
  const between = lines.length > 0 && left.length > 0 ? [GAP] : [];
  const all = [...lines, ...between, ...left];
  const moved = all.some((line) => line.startsWith(came) || line.startsWith(gone));
  return moved || evenUnmoved ? all : [];
}
