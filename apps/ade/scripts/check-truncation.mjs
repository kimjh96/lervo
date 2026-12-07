// The component check for how text truncates (ADE design system, "Truncation"; ADE craft rules,
// 19): a path or identifier truncates in the middle, through `MiddleTruncate` from `@lervo/ui`, so the file's
// own name, the end that tells paths apart, is never the end an ellipsis cuts. A path rendered as
// a plain text child would truncate at its end, as the tool lines' and turn summaries' paths did
// before 2026-12-04.
import { readFile } from "node:fs/promises";
import { relative } from "node:path";

import { interfaceFiles } from "./interface-sources.mjs";

/** An expression that reads a path: `path`, `hit.path`, `props.filePath`, and the like. */
const PATH_CHILD = /\{\s*((?:[\w$]+\.)*[\w$]*(?:path|Path|paths\[[^\]]*\]))\s*\}/gu;

/**
 * The violations in one component: a path rendered as a text child of an element, outside
 * `MiddleTruncate`'s `text`.
 */
export function truncationViolations(source, file) {
  const violations = [];
  for (const match of source.matchAll(PATH_CHILD)) {
    const before = source.slice(Math.max(0, match.index - 1), match.index);
    // An attribute's value, such as `title={path}` or `text={path}`, and a template literal's
    // part are not text children.
    if (before === "=" || before === "$") continue;
    violations.push(`${file}: renders ${match[1]} as text; a path truncates in the middle`);
  }
  return violations;
}

/** Every violation in the interface's components. */
export async function checkTruncation(root) {
  const violations = [];
  for await (const path of interfaceFiles(root, /\.tsx$/u))
    violations.push(...truncationViolations(await readFile(path, "utf8"), relative(root, path)));
  return violations;
}
