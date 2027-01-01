// Lays this checkout's recorder over an older tree, for the trial of ADR-1183's step 3 on past
// failures. Trees older than the recorder have none of its files.
//   past-overlay.mjs <source checkout> <target checkout>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { overlayFiles } from "./lib/past-overlay-files.mjs";

const OWNED = "scripts/quality/";
const [source, target] = process.argv.slice(2).map((path) => resolve(path));
const files = overlayFiles(source);
const laid = [];
for (const file of files) {
  // A file outside the scripts belongs to the older tree when it has one.
  if (!file.startsWith(OWNED) && existsSync(resolve(target, file))) continue;
  mkdirSync(dirname(resolve(target, file)), { recursive: true });
  cpSync(resolve(source, file), resolve(target, file));
  laid.push(file);
}
// A file Git does not know would end the proof by itself.
execFileSync("git", ["add", "--force", "--", ...laid], { cwd: target });
process.stdout.write(`${laid.length} files laid over\n`);
