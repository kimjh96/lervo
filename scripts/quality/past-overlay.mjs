// Lays this checkout's recorder over an older tree, for the trial of ADR-1183's step 3 on past
// failures. Trees older than the recorder have none of its files.
//   past-overlay.mjs <source checkout> <target checkout>
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

const ROOTS = [
  "scripts/quality/ci-vitest.config.mjs",
  "scripts/quality/past-mark.mjs",
  "scripts/quality/lib/ci-proof-recorder.mjs",
];
const RELATIVE_IMPORT =
  /(?:from\s+|import\s+|import\(|require\(|new URL\(|resolve\()"(\.{1,2}\/[^"]+\.(?:mjs|cjs))"/gu;
const OWNED = "scripts/quality/";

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

const [source, target] = process.argv.slice(2).map((path) => resolve(path));
const files = overlayFiles(source);
for (const file of files) {
  // A file outside the scripts belongs to the older tree when it has one.
  if (!file.startsWith(OWNED) && existsSync(resolve(target, file))) continue;
  mkdirSync(dirname(resolve(target, file)), { recursive: true });
  cpSync(resolve(source, file), resolve(target, file));
}
process.stdout.write(`${files.length} files laid over\n`);
