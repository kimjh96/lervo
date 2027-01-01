// What the record says of each planted fault for every test file. Runs no test.
//   node marks.mjs <tools> <root> <base dir> <faults.json> <out.json> <caught.json>
// `caught.json`: { fault id: [test files it fails] }; only these faults are judged.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { readRecord } from "./record.mjs";
import { GIT_OUTPUT_LIMIT } from "./settings.mjs";

const [tools, root, base, list, out, chosen] = process.argv.slice(2);
const caught = JSON.parse(readFileSync(chosen, "utf8"));
const index = resolve(root, ".git", `planted-index-${process.pid}`);
const env = { ...process.env, GIT_INDEX_FILE: index };
const git = (args, input) =>
  execFileSync("git", args, { cwd: root, env, input, maxBuffer: GIT_OUTPUT_LIMIT }).toString();
const before = git(["rev-parse", "HEAD^{tree}"]).trim();
const record = await readRecord(tools, root, base);
const builders = record.builders();
const result = {};
for (const fault of JSON.parse(readFileSync(list, "utf8")).faults) {
  if (!Object.hasOwn(caught, fault.id)) continue;
  const text = git(["show", `HEAD:${fault.file}`]);
  const planted = text.slice(0, fault.start) + fault.to + text.slice(fault.end);
  const blob = git(["hash-object", "-w", "--stdin"], planted).trim();
  git(["read-tree", "HEAD"]);
  git(["update-index", "--cacheinfo", `100644,${blob},${fault.file}`]);
  const after = git(["write-tree"]).trim();
  const blind = { file: fault.file, tests: caught[fault.id] };
  const said = record.judge({ before, after, entries: record.entries, builders, blind });
  if (said.changed.length !== 1) throw new Error(`changed ${said.changed}`);
  result[fault.id] = said;
  const missed = caught[fault.id].filter((file) => said.marks[file] === undefined);
  console.log(fault.id, `holds ${said.holds}`, `blind ${said.blind.length}`, missed.join(" "));
  if (missed.length > 0) console.log("MISS", fault.id, missed.join(" "));
}
rmSync(index, { force: true });
writeFileSync(out, JSON.stringify(result));
console.log(`marked ${Object.keys(result).length} of ${Object.keys(caught).length}`);
