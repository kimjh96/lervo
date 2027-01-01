// Lays this checkout's recorder over an older tree, for the trial of ADR-1183's step 3 on past
// failures. Trees older than the recorder have none of its files.
//   past-overlay.mjs <source checkout> <target checkout>
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { overlayFiles } from "./lib/past-overlay-files.mjs";

const OWNED = "scripts/quality/";
const [source, target] = process.argv.slice(2).map((path) => resolve(path));
const files = overlayFiles(source);
for (const file of files) {
  // A file outside the scripts belongs to the older tree when it has one.
  if (!file.startsWith(OWNED) && existsSync(resolve(target, file))) continue;
  mkdirSync(dirname(resolve(target, file)), { recursive: true });
  cpSync(resolve(source, file), resolve(target, file));
}
process.stdout.write(`${files.length} files laid over\n`);
