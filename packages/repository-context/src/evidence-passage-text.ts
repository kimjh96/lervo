import type { QualityPassage } from "./repository-quality-evidence.js";

/** Starts each line of a document's own text, so none reads as a line of the answer around it. */
const QUOTED = "| ";

type ShownPassage = Pick<QualityPassage, "path" | "headings" | "content">;

/** A passage as an answer shows it: its document and headings in one line, then its own text. */
export function evidencePassageLines({ path, headings, content }: ShownPassage): string[] {
  return [
    [path, ...headings.map((heading) => heading.replace(/\s+/gu, " "))].join(" › "),
    ...content
      .trimEnd()
      .split("\n")
      .map((line) => `${QUOTED}${line}`.trimEnd()),
  ];
}

/** The bytes a passage takes of an answer, so a bound on passages also holds for their headings. */
export function evidencePassageBytes(passage: ShownPassage): number {
  return Buffer.byteLength(`${evidencePassageLines(passage).join("\n")}\n`);
}
