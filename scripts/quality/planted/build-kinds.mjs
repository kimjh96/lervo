// Plants changes of build scripts and compilers, builds the workspace again, and runs the tests that
// read what came out otherwise.
//   node build-kinds.mjs <tools> <root> <base dir> <faults.json> <out.json> <part> <parts>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { hash } from "./order.mjs";
import { readRecord } from "./record.mjs";
import {
  BUILD_LIMIT_S,
  GIT_OUTPUT_LIMIT,
  INSTALL_LIMIT_S,
  NAMERS,
  READERS,
  TESTS_LIMIT_S,
  WORKERS,
} from "./settings.mjs";
import { command, failingThrice, passingThrice } from "./test-runs.mjs";

const [tools, root, base, list, out, part, parts] = process.argv.slice(2);
const until = Date.now() + Number(process.env.MINUTES) * 60_000;
const at = (path) => resolve(root, path);
const git = (args, env = {}) =>
  execFileSync("git", args, {
    cwd: root,
    env: { ...process.env, ...env },
    maxBuffer: GIT_OUTPUT_LIMIT,
  }).toString();
const lines = (text) => text.split("\0").filter(Boolean);
const testing = {
  report: resolve(process.env.RUNNER_TEMP, `tests-${part}.json`),
  limit: TESTS_LIMIT_S,
  workers: WORKERS,
};
const snapshot = resolve(process.env.RUNNER_TEMP, `outputs-${part}.tar`);

/** What the build makes: everything ignored below a package, but what was installed. */
const outputDirectories = () =>
  lines(git(["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"])).filter(
    (path) => /^(?:apps|packages)\//u.test(path) && !path.includes("node_modules"),
  );
function digests() {
  const files = lines(git(["ls-files", "-o", "-i", "--exclude-standard", "-z"])).filter(
    (path) => /^(?:apps|packages)\//u.test(path) && !path.includes("node_modules"),
  );
  const contents = (path) => {
    const found = lstatSync(at(path));
    if (found.isSymbolicLink()) return readlinkSync(at(path));
    return found.isFile() ? readFileSync(at(path)) : "";
  };
  return new Map(
    files.map((path) => [path, createHash("sha256").update(contents(path)).digest("hex")]),
  );
}
const differing = (left, right) =>
  [...new Set([...left.keys(), ...right.keys()])].filter(
    (path) => left.get(path) !== right.get(path),
  );
const clean = () => {
  for (const path of outputDirectories()) rmSync(at(path), { recursive: true, force: true });
};
const NATIVE_TRANSFER = "scripts/distribution/native-runtime-transfer.mjs";
/** Builds as the checks do: the native files that another system made come first. */
async function build() {
  const native = resolve(process.env.RUNNER_TEMP, "native-runtime");
  const placed = await command(root, "node", [NATIVE_TRANSFER, "restore", native], BUILD_LIMIT_S);
  return placed.code === 0 ? command(root, "pnpm", ["build"], BUILD_LIMIT_S) : placed;
}
const install = (...flags) => command(root, "pnpm", ["install", ...flags], INSTALL_LIMIT_S);

const original = digests();
execFileSync("tar", ["-cf", snapshot, ...outputDirectories()], { cwd: root });
// A control: the same sources built again. What differs then says nothing about a fault.
clean();
const again = await build();
if (again.code !== 0) throw new Error(`the base does not build again: ${again.text}`);
const unsteady = new Set(differing(original, digests()));
console.log(`outputs ${original.size}, other bytes without a fault: ${[...unsteady].join(" ")}`);

const record = await readRecord(tools, root, base);
const before = git(["rev-parse", "HEAD^{tree}"]).trim();
const known = [];
for (const { outputs, proofs } of record.shards)
  for (const proof of proofs.values()) {
    const used = [...proof.inputs, ...proof.read].filter((path) => outputs.has(path));
    const places = [...proof.trees, ...proof.listings.map(([path]) => path)];
    known.push({ file: proof.file, used, places });
  }
const texts = new Map(known.map(({ file }) => [file, readFileSync(at(file), "utf8")]));
const byHash = (files, salt) =>
  files.toSorted((left, right) => (hash(salt, left) < hash(salt, right) ? -1 : 1));

/** Readers by the record, and files whose text names the script or an output: these need no record. */
function testsOf(fault, changed) {
  const other = new Set(changed);
  const near = (path) => changed.some((each) => each.startsWith(`${path}/`));
  const readers = known.filter(
    ({ used, places }) => used.some((path) => other.has(path)) || places.some(near),
  );
  const names = changed
    .map((path) => basename(path))
    .filter((name) => !/^index\.|\.map$/u.test(name));
  const words = new Set([...(fault.file ? [basename(fault.file)] : []), ...names]);
  const namers = [...texts].filter(([, text]) => [...words].some((word) => text.includes(word)));
  const chosen = byHash(
    readers.map(({ file }) => file),
    fault.id,
  ).slice(0, READERS);
  const more = byHash(
    namers.map(([file]) => file).filter((file) => !chosen.includes(file)),
    fault.id,
  ).slice(0, NAMERS);
  return { tests: [...chosen, ...more], readers: readers.length, namers: namers.length };
}

/** Plants the change; an install follows a new version. Returns what went wrong, or `null`. */
async function plant(fault) {
  if (fault.package) {
    const manifests = lines(git(["ls-files", "-z", "--", "package.json", "*/package.json"]));
    const entry = new RegExp(`("${fault.package}": )"[^"]+"`, "gu");
    let count = 0;
    for (const path of manifests.filter((each) =>
      /^(?:(?:apps|packages)\/[^/]+\/)?package\.json$/u.test(each),
    )) {
      const text = readFileSync(at(path), "utf8");
      const next = text.replace(entry, (_, name) => `${name}"${fault.to}"`);
      if (next === text) continue;
      writeFileSync(at(path), next);
      count++;
    }
    if (count === 0) throw new Error(`no manifest names ${fault.package}`);
    const installed = await install("--no-frozen-lockfile");
    return installed.code === 0 ? null : `install: ${installed.text}`;
  }
  const text = readFileSync(at(fault.file), "utf8");
  if (fault.start === undefined) {
    if (!text.includes(fault.from)) throw new Error(`differs ${fault.id}`);
    writeFileSync(at(fault.file), text.replaceAll(fault.from, fault.to));
  } else {
    if (text.slice(fault.start, fault.end) !== fault.from) throw new Error(`differs ${fault.id}`);
    writeFileSync(at(fault.file), text.slice(0, fault.start) + fault.to + text.slice(fault.end));
  }
  return null;
}
async function restore(fault) {
  git(["checkout", "--", "."]);
  if (fault.package) {
    const installed = await install("--frozen-lockfile");
    if (installed.code !== 0) throw new Error(`the base does not install: ${installed.text}`);
  }
  clean();
  execFileSync("tar", ["-xf", snapshot], { cwd: root });
  const left = differing(original, digests());
  if (left.length > 0) throw new Error(`not restored: ${left.slice(0, 5)}`);
}

/** The tree with the change, from the checkout itself. */
function plantedTree() {
  const env = { GIT_INDEX_FILE: resolve(root, ".git", `planted-index-${process.pid}`) };
  git(["read-tree", "HEAD"], env);
  git(["add", "-u"], env);
  const tree = git(["write-tree"], env).trim();
  rmSync(env.GIT_INDEX_FILE, { force: true });
  return tree;
}

const log = [];
const passes = new Map();
const faults = JSON.parse(readFileSync(list, "utf8")).faults;
for (const [index, fault] of faults.entries()) {
  if (index % Number(parts) !== Number(part)) continue;
  const entry = { id: fault.id, file: fault.file ?? fault.package };
  log.push(entry);
  if (Date.now() > until) {
    entry.ended = "no time";
    continue;
  }
  const started = Date.now();
  clean();
  const trouble = await plant(fault);
  const built = trouble === null ? await build() : null;
  if (trouble !== null) Object.assign(entry, { ended: "not installed", why: trouble });
  else if (built.code !== 0)
    Object.assign(entry, { ended: "the build caught it", why: built.text });
  else {
    const changed = differing(original, digests()).filter((path) => !unsteady.has(path));
    Object.assign(entry, { outputs: changed.length, sample: changed.slice(0, 12) });
    const { tests, readers, namers } = testsOf(fault, changed);
    Object.assign(entry, { tests: tests.length, readers, namers });
    if (changed.length === 0) entry.ended = "equal bytes";
    if (tests.length > 0) {
      const ran = await failingThrice(root, tests, testing);
      Object.assign(entry, { states: ran.states, why: ran.why, failing: ran.failing });
    }
    // Asked only now, and never used to choose what runs.
    const said = record.judge({
      before,
      after: plantedTree(),
      entries: record.entries,
      builders: record.builders(),
    });
    entry.changed = said.changed;
    entry.holds = said.holds;
    entry.marks = Object.fromEntries(tests.map((file) => [file, said.marks[file] ?? []]));
  }
  await restore(fault);
  const unknown = (entry.failing ?? []).filter((file) => !passes.has(file));
  for (const [file, states] of Object.entries(await passingThrice(root, unknown, testing)))
    passes.set(file, states);
  entry.base = Object.fromEntries((entry.failing ?? []).map((file) => [file, passes.get(file)]));
  entry.caught = (entry.failing ?? []).filter((file) =>
    passes.get(file).every((state) => state === "pass"),
  );
  entry.missed = entry.caught.filter((file) => entry.marks[file].length === 0);
  entry.seconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(out, JSON.stringify(log));
  console.log(
    fault.id,
    entry.file,
    entry.ended ?? `outputs ${entry.outputs}`,
    `caught by ${entry.caught.length} of ${entry.tests ?? 0}`,
    `holds ${entry.holds ?? "-"}`,
    `${entry.seconds}s`,
  );
  if (entry.missed.length > 0) console.log("MISS", fault.id, entry.missed.join(" "));
}
writeFileSync(out, JSON.stringify(log));
