/**
 * What an agent's memory entry rests on, as far as a program can tell without reading its meaning
 * (ADR-1071): the work records it names, and the lines of its files around the names it uses.
 */
import type { AgentMemoryEntry } from "./agent-memory-entry.js";

/** A work record as entries name it: whole, or by its first eight digits or more. */
const WORK_REFERENCE = /\bpli_[0-9a-f]{8,24}\b/gu;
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
