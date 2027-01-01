// Which files the recorder of ADR-1183's step 3 needs in an older tree.
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const ROOTS = [
  "scripts/quality/ci-vitest.config.mjs",
  "scripts/quality/past-run.mjs",
  "scripts/quality/past-mark.mjs",
  "scripts/quality/lib/ci-proof-recorder.mjs",
];
const RELATIVE_IMPORT =
  /(?:from\s+|import\s+|import\(|require\(|new URL\(|resolve\()"(\.{1,2}\/[^"]+\.(?:mjs|cjs))"/gu;

/** Every file that the roots load, by path from the checkout. */
export function overlayFiles(source) {
  const found = new Set();
  const visit = (path) => {
    if (found.has(path) || !existsSync(resolve(source, path))) return;
    found.add(path);
    for (const [, imported] of readFileSync(resolve(source, path), "utf8").matchAll(
      RELATIVE_IMPORT,
    ))
      visit(relative(source, resolve(source, dirname(path), imported)));
  };
  ROOTS.forEach(visit);
  return [...found];
}
