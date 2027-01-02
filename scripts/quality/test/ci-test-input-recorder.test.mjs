import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, it } from "vitest";

import { readCiTestSpool } from "../lib/ci-test-ledger-spool.mjs";
import { createCiTestLedger } from "../lib/ci-test-ledger.mjs";
import { createCiTestInputSnapshot } from "../lib/ci-test-shadow-inputs.mjs";

const program = resolve(import.meta.dirname, "fixtures/ci-test-input-program.mjs");
const programPath = "scripts/quality/test/fixtures/ci-test-input-program.mjs";
const recorder = resolve(import.meta.dirname, "../lib/ci-test-input-recorder.cjs");
const testFile = "scripts/quality/test/recorded-sample.test.mjs";
let scratch;

beforeEach(async () => {
  scratch = await mkdtemp(resolve(tmpdir(), "lervo-ci-recorder-"));
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/**
 * A clean environment, so an outer recorder running these tests does not mix in. Its home is the
 * account's own, which the recorder names as the host's: a test's private home lies in its run's
 * temporary folder and is recorded as temporary.
 */
function environment(overrides = {}) {
  const {
    NODE_OPTIONS: _options,
    LERVO_CI_TEST_LEDGER: _switch,
    LERVO_CI_TEST_LEDGER_DIRECTORY: _directory,
    LERVO_CI_TEST_FILE: _file,
    ...rest
  } = process.env;
  return {
    ...rest,
    HOME: userInfo().homedir,
    NODE_OPTIONS: `--require=${JSON.stringify(recorder)}`,
    LERVO_CI_TEST_LEDGER_DIRECTORY: resolve(scratch, "ledger"),
    LERVO_CI_TEST_FILE: testFile,
    ...overrides,
  };
}

async function spool() {
  const directory = resolve(scratch, "ledger/spool");
  const names = (await readdir(directory)).filter((name) => name.endsWith(".json"));
  return Promise.all(
    names.map(async (name) => JSON.parse(await readFile(resolve(directory, name), "utf8"))),
  );
}

it("records reads, listings, absent probes, modules, children, sockets, SQLite and the clock", async () => {
  execFileSync(process.execPath, [program, "all"], { cwd: scratch, env: environment() });
  const records = await spool();
  const main = records.find((record) => record.invocation.at(-1) === "all");
  expect(main).toMatchObject({ file: testFile, role: "process", end: "exit", truncated: false });
  for (const input of [
    "package.json",
    "README.md",
    "docs",
    programPath,
    "scripts/quality/lib/generated-text.mjs",
    "scripts/quality/ci-test-durations.json",
  ])
    expect(main.inputs).toContain(input);
  expect(Object.keys(main.listings)).toEqual(["scripts/quality"]);
  expect(main.listings["scripts/quality"]).toEqual({
    plain: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
  });
  // The shadow predictor recomputes the same listing digest for the unchanged directory.
  const repositoryRoot = resolve(import.meta.dirname, "../../..");
  expect(createCiTestInputSnapshot(repositoryRoot).listing("scripts/quality", false)).toBe(
    main.listings["scripts/quality"].plain,
  );
  expect(main.absent).toContain("scripts/quality/absent-recorder-probe.mjs");
  expect(main.dependencies.some((key) => key.startsWith("pnpm:yaml@"))).toBe(true);
  expect(main.inputs.some((input) => input.includes("lervo-recorder-program-"))).toBe(false);
  expect(main.counts.temporary).toBeGreaterThan(0);
  expect(main.host).toEqual(["~/.lervo-ci-recorder-absent-probe"]);
  expect(main.counts).toMatchObject({ clockNow: 1, clockConstruct: 1 });
  expect(main.notes).toContain("sqlite_unobserved");
  expect(main.counts.loopback).toBeGreaterThanOrEqual(1);
  expect(main.external).toEqual(["192.0.2.1:9"]);

  // Children that can never have a record collapse into one entry per identical command.
  const children = main.children.map(({ command, pid, inherited, failed, cwd, count }) =>
    [command, pid === null ? "no pid" : "pid", inherited, failed, cwd, count].join(" "),
  );
  expect(children).toEqual([
    "node pid true false <temporary> 1",
    "node pid true false <temporary> 1",
    "node pid true false <temporary> 1",
    "git no pid false false . 1",
    "git no pid false false <temporary> 3",
    "missing-executable no pid false true <temporary> 1",
  ]);
  const childRecords = records.filter((record) => record.invocation.at(-1) === "child");
  expect(childRecords).toHaveLength(3);
  for (const child of childRecords) {
    expect(child).toMatchObject({ ppid: main.pid, file: testFile, end: "exit" });
    expect(child.inputs).toContain("pnpm-workspace.yaml");
  }

  // Treat the program as the file's worker to isolate the other reasons.
  main.role = "worker";
  const tracked = new Set(records.flatMap((record) => record.inputs));
  const ledger = createCiTestLedger({
    results: [{ file: testFile, result: "passed", tests: {}, durationMs: 5, collectMs: 7 }],
    records,
    tracked,
    generated: new Map(),
    workspaces: new Map(),
    toolchain: { digest: "sha256:toolchain", components: {} },
    run: { id: "local" },
  });
  const [file] = ledger.files;
  expect(file.uncacheableReasons).toEqual(["git_in_repository", "network", "host_state"]);
  expect(file.children).toMatchObject({
    spawned: 8,
    observed: 3,
    failed: 1,
    gitInRepository: 1,
    gitOutsideRepository: 3,
  });
  expect(file.children.unobserved).toEqual({});
  expect(file.inputs.map((index) => ledger.paths[index])).toContain("pnpm-workspace.yaml");
});

/** Runs `code` under the recorder from the repository root and returns its main record. */
async function recordProgram(code) {
  await rm(resolve(scratch, "ledger"), { recursive: true, force: true });
  execFileSync(process.execPath, ["-e", code], {
    cwd: resolve(import.meta.dirname, "../../.."),
    env: environment(),
  });
  const records = await spool();
  expect(records).toHaveLength(1);
  return records[0];
}

it("keeps the global setup's record as it was when the setup ended (ADR-1225)", async () => {
  const code = `const { readFileSync } = require("node:fs");
const recorder = require(${JSON.stringify(recorder)});
recorder.setupComplete();
recorder.setupStarted();
readFileSync("package.json");
recorder.setupComplete();
readFileSync("README.md");
require("node:child_process").execFileSync("git", ["--version"]);`;
  const repositoryRoot = resolve(import.meta.dirname, "../../..");
  execFileSync(process.execPath, ["-e", code], { cwd: repositoryRoot, env: environment() });
  const [record, ...others] = await spool();
  expect(others).toEqual([]);
  expect(record).toMatchObject({ role: "setup", file: "<global setup>", end: "setup" });
  expect(record.reads).toContain("package.json");
  expect(record.inputs).not.toContain("README.md");
  expect(record.children).toEqual([]);
});

it.each([
  ["is off", "process.env.LERVO_CI_TEST_LEDGER = 'off';", "the recorder is off"],
  [
    "could not start",
    "Object.defineProperty(process, 'emit', { value: process.emit, configurable: false });",
    "the recorder could not start",
  ],
  [
    "belongs to a worker",
    "process.argv[1] = '/tinypool/dist/entry/process.js';",
    "this process is a worker of test files",
  ],
  ["runs", "", "started"],
])("says why the setup is not recorded when the recorder %s", (_name, before, said) => {
  const library = pathToFileURL(resolve(import.meta.dirname, "../lib/ci-test-setup-record.mjs"));
  const code = `${before}
import(${JSON.stringify(library.href)}).then(({ startSetupRecord }) => {
  try { startSetupRecord(); console.log("started"); } catch (error) { console.log(error.message); }
});`;
  // An outer recorder would otherwise give this program one of its own.
  const { NODE_OPTIONS: _preload, ...env } = environment();
  const output = execFileSync(process.execPath, ["-e", code], { env, encoding: "utf8" });
  expect(output.trim()).toBe(said);
});

it("leaves a worker's record to its test file when a test starts the setup's (ADR-1225)", async () => {
  const entry = resolve(scratch, "tinypool/dist/entry/process.js");
  await mkdir(dirname(entry), { recursive: true });
  await writeFile(
    entry,
    `const recorder = require(${JSON.stringify(recorder)});
if (recorder.setupStarted()) throw new Error("a worker started it");
recorder.setupComplete();
require("node:fs").readFileSync("package.json");`,
  );
  const repositoryRoot = resolve(import.meta.dirname, "../../..");
  execFileSync(process.execPath, [entry], { cwd: repositoryRoot, env: environment() });
  const [record] = await spool();
  expect(record).toMatchObject({ role: "worker", end: "exit" });
  expect(record.file).not.toBe("<global setup>");
  expect(record.inputs).toContain("package.json");
});

it("records repository writes and dependency writes from every process", async () => {
  const probe = `node_modules/.lervo-ci-write-probe-${process.pid}`;
  try {
    const record = await recordProgram(`const fs = require("node:fs");
fs.mkdirSync(${JSON.stringify(probe)}, { recursive: true });
fs.writeFileSync(${JSON.stringify(`${probe}/x`)}, "x");
fs.renameSync(${JSON.stringify(`${probe}/x`)}, ${JSON.stringify(`${probe}/y`)});
fs.symlinkSync("../../package.json", ${JSON.stringify(`${probe}/link`)});
fs.openSync("README.md", "r");
fs.open("README.md", () => {});`);
    expect(record.writes).toEqual([`package:.lervo-ci-write-probe-${process.pid}`]);
    // A link target is read under the link's name, and a callback in the flags slot means `r`.
    expect(record.inputs).toContain("package.json");
    expect(record.inputs).toContain("README.md");
    expect(record.notes).not.toContain("unobserved_write");
  } finally {
    rmSync(resolve(import.meta.dirname, "../../..", probe), { recursive: true, force: true });
  }
});

// r5 of the 2026-11-15 review: a Buffer path was read without being recorded, so the closure
// looked complete. A Buffer path is now read as the file it names, a descriptor is covered by its
// observed `open`, and any other path the recorder cannot read leaves the closure open.
it("r5: records Buffer paths and marks paths it cannot read as text", async () => {
  const readsBuffer = await recordProgram(`const fs = require("node:fs");
fs.readFileSync(Buffer.from("README.md"));
fs.readFileSync(fs.openSync("package.json", "r"));
fs.existsSync("vitest.config.ts");
fs.existsSync(Buffer.from("scripts/quality/absent-buffer-probe"));`);
  expect(readsBuffer.inputs).toEqual(
    expect.arrayContaining(["README.md", "package.json", "vitest.config.ts"]),
  );
  // ADR-1183, step 3: seeing that a file is there is not reading it.
  expect(readsBuffer.reads).toEqual(expect.arrayContaining(["README.md", "package.json"]));
  expect(readsBuffer.reads).not.toContain("vitest.config.ts");
  expect(readsBuffer.absent).toContain("scripts/quality/absent-buffer-probe");
  expect(readsBuffer.notes).not.toContain("unobserved_path");
  const unreadable = await recordProgram(`const fs = require("node:fs");
try { fs.readFileSync(Buffer.from([0x52, 0xff])); } catch {}
fs.promises.open("README.md").then(async (handle) => { await fs.promises.readFile(handle); await handle.close(); });`);
  expect(unreadable.notes).toContain("unobserved_path");
  expect(unreadable.notes).not.toContain("unobserved_write");
  const writer = await recordProgram(`const fs = require("node:fs");
try { fs.writeFileSync(Buffer.from([0x2f, 0xff]), "x"); } catch {}`);
  expect(writer.notes).toContain("unobserved_write");
  const ledger = createCiTestLedger({
    results: [testFile, "scripts/quality/test/bystander.test.mjs"].map((file) => ({
      file,
      result: "passed",
      tests: { passed: 1, failed: 0, skipped: 0, pending: 0 },
      durationMs: 1,
      collectMs: 1,
    })),
    records: [
      { ...writer, role: "worker", end: "exit" },
      {
        ...writer,
        pid: writer.pid + 1,
        file: "scripts/quality/test/bystander.test.mjs",
        notes: [],
        role: "worker",
        end: "exit",
      },
    ],
    tracked: new Set([testFile, "README.md"]),
    generated: new Map(),
    workspaces: new Map(),
    toolchain: { digest: "sha256:g", components: {} },
    run: { id: "1", shard: { index: 1, count: 1 } },
  });
  expect(ledger.files.map((file) => file.uncacheableReasons)).toEqual([
    ["unobserved_input"],
    ["shard_written_input"],
  ]);
});

it("keeps every result and failure identical with the recorder on", () => {
  const run = (env) =>
    execFileSync(process.execPath, [program, "results"], { cwd: scratch, env, encoding: "utf8" });
  const recorded = run(environment());
  const { NODE_OPTIONS: _options, ...plain } = environment();
  expect(recorded).toBe(run(plain));
  expect(JSON.parse(recorded)).toMatchObject({ stream: true, missingStream: "ENOENT" });
  expect(JSON.parse(recorded)).toMatchObject({
    exists: false,
    stat: true,
    date: true,
    constructor: true,
  });
});

it("keeps a whole record of a process killed without warning (ADR-1229)", async () => {
  const child = spawn(process.execPath, [program, "wait"], {
    cwd: scratch,
    env: environment(),
    stdio: ["ignore", "pipe", "inherit"],
  });
  // The program reads again after the recorder's one-second spool interval, then says so.
  await new Promise((done) =>
    child.stdout.on("data", (data) => String(data).includes("spooled") && done()),
  );
  child.kill("SIGKILL");
  const [code, signal] = await new Promise((done) =>
    child.on("exit", (...outcome) => done(outcome)),
  );
  expect({ code, signal }).toEqual({ code: null, signal: "SIGKILL" });
  const [record] = await spool();
  expect(record).toMatchObject({ pid: child.pid, end: null, journaled: true });
  const [whole] = await readCiTestSpool(resolve(scratch, "ledger"));
  expect(whole).toMatchObject({ pid: child.pid, end: "journal" });
  expect(whole.inputs).toContain("tsconfig.json");
  expect(whole.inputs).toContain("package.json");
});

it.each([
  [
    "the module hooks of a process, which Node ends itself",
    `require("node:module").register("data:text/javascript,export const load = (url, _, next) => next(url);");
import("node:path");`,
    null,
  ],
  [
    "a worker that is stopped as soon as it runs",
    `const { Worker } = require("node:worker_threads");
const worker = new Worker("setInterval(() => {}, 1000)", { eval: true });
worker.once("online", () => worker.terminate());`,
    null,
  ],
  [
    "a worker that ends by itself",
    `const { Worker } = require("node:worker_threads");
new Worker("1", { eval: true });`,
    "exit",
  ],
])("leaves a record of the thread of %s (ADR-1227)", async (_name, code, end) => {
  execFileSync(process.execPath, ["-e", code], { cwd: scratch, env: environment() });
  const threads = (await spool()).filter(({ threadId }) => threadId !== 0);
  expect(threads).toMatchObject([{ file: testFile, role: "process", end }]);
});

it("stays inert when the repository variable switches the ledger off", () => {
  const result = spawnSync(process.execPath, [program, "results"], {
    cwd: scratch,
    env: environment({ LERVO_CI_TEST_LEDGER: "off" }),
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  expect(existsSync(resolve(scratch, "ledger"))).toBe(false);
  const missingDirectory = spawnSync(process.execPath, [program, "results"], {
    cwd: scratch,
    env: environment({ LERVO_CI_TEST_LEDGER_DIRECTORY: "" }),
    encoding: "utf8",
  });
  expect(missingDirectory.stdout).toBe(result.stdout);
  expect(existsSync(resolve(scratch, "ledger"))).toBe(false);
});

/** Runs `code` from the repository root, and answers what it printed and the records it left. */
async function startedBy(code, cwd = resolve(import.meta.dirname, "../../..")) {
  const output = execFileSync(process.execPath, ["-e", code], {
    cwd,
    env: environment(),
    encoding: "utf8",
  });
  return { output, records: await spool() };
}

const printsItself = `require("node:fs").readFileSync(process.env.READS);
console.log(JSON.stringify([process.env.NODE_OPTIONS ?? null, Object.keys(process.env).filter((name) => name.startsWith("LERVO_CI_"))]));`;

it.each([
  ["spawnSync", "cp.spawnSync(process.execPath, args, { env }).stdout"],
  ["execFileSync", "cp.execFileSync(process.execPath, args, { env })"],
  ["a name on the child's own PATH", "cp.execFileSync('node', args, { env })"],
  ["spawn", "await once(cp.spawn(process.execPath, args, { env }))"],
  ["execFile", "await once(cp.execFile(process.execPath, args, { env }))"],
])("records a Node child with a clean environment from %s (ADR-1229)", async (_name, start) => {
  const { output, records } = await startedBy(`const cp = require("node:child_process");
const args = ["-e", ${JSON.stringify(printsItself)}];
const PATH = require("node:path").dirname(process.execPath);
const once = (child) => new Promise((done) => { let text = ""; child.stdout.on("data", (data) => { text += data; }); child.on("close", () => done(text)); });
(async () => {
  let env = { PATH, READS: "package.json" };
  process.stdout.write(${start});
  env = { PATH, READS: "README.md", NODE_OPTIONS: "--no-warnings" };
  process.stdout.write(${start});
})();`);
  // Each child sees the environment its caller gave it.
  expect(output).toBe('[null,[]]\n["--no-warnings",[]]\n');
  const parent = records.find(({ children }) => children.length > 0);
  expect(parent.children).toMatchObject([
    { inherited: true, failed: false },
    { inherited: true, failed: false },
  ]);
  const children = parent.children.map(({ pid }) => records.find((record) => record.pid === pid));
  expect(children).toMatchObject([
    { ppid: parent.pid, file: testFile, end: "exit" },
    { ppid: parent.pid, file: testFile, end: "exit" },
  ]);
  expect(children[0].inputs).toContain("package.json");
  expect(children[1].inputs).toContain("README.md");
});

it("records the clean children of a clean child, and a script that Node runs", async () => {
  const script = resolve(scratch, "tool");
  await writeFile(
    script,
    `#!/usr/bin/env node
require("node:child_process").execFileSync(process.execPath, ["-e", "require('node:fs').readFileSync('README.md')"], { env: {} });`,
    { mode: 0o700 },
  );
  const { records } = await startedBy(
    `require("node:child_process").execFileSync(${JSON.stringify(script)}, [], { env: { PATH: require("node:path").dirname(process.execPath) + ":/usr/bin:/bin" } });`,
  );
  expect(records).toHaveLength(3);
  expect(records.every(({ file, end }) => file === testFile && end === "exit")).toBe(true);
  expect(records.flatMap(({ inputs }) => inputs)).toContain("README.md");
});

it("leaves a child alone that refuses a recorder, has its own, or is no Node", async () => {
  const { output, records } = await startedBy(`const cp = require("node:child_process");
const show = ["-e", "console.log(JSON.stringify(Object.keys(process.env).filter((name) => /^(LERVO_CI|NODE_OPT)/.test(name))))"];
const run = (env) => process.stdout.write(cp.execFileSync(process.execPath, show, { env }));
run({ LERVO_CI_TEST_LEDGER: "off" });
run({ LERVO_CI_TEST_LEDGER_DIRECTORY: ${JSON.stringify(resolve(scratch, "other"))} });
console.log(String(cp.execFileSync("/usr/bin/env", [], { env: { ONLY: "this" } })).includes("LERVO_CI"));`);
  expect(output).toBe('["LERVO_CI_TEST_LEDGER"]\n["LERVO_CI_TEST_LEDGER_DIRECTORY"]\nfalse\n');
  expect(records).toHaveLength(1);
  expect(records[0].children.every(({ inherited }) => !inherited)).toBe(true);
});

it("records the threads of a clean child and names one that has no recorder (ADR-1229)", async () => {
  const child = `require("node:module").register("data:text/javascript,export const load = (url, _, next) => next(url);");
import("node:path").then(() => {
  const { Worker } = require("node:worker_threads");
  new Worker("1", { eval: true }).on("exit", () => new Worker("1", { eval: true, env: {} }));
});`;
  const { records } = await startedBy(
    `require("node:child_process").execFileSync(process.execPath, ["--no-warnings", "-e", ${JSON.stringify(child)}], { env: {} });`,
  );
  const own = records.find(({ threads }) => threads.length > 0);
  expect(own.threads).toHaveLength(3);
  const recorded = records.filter(({ pid, threadId }) => pid === own.pid && threadId !== 0);
  expect(recorded.map(({ threadId }) => threadId).sort()).toEqual(own.threads.slice(0, 2).sort());
});

it("keeps in a killed child's journal all that a whole record says of the same program", async () => {
  const program = (end) => `const fs = require("node:fs");
fs.existsSync("scripts/quality/absent-journal-probe"); fs.readdirSync("scripts/quality");
fs.readFileSync("README.md"); require("yaml");
fs.existsSync(require("node:os").homedir() + "/.lervo-ci-recorder-absent-probe");
require("node:child_process").execFileSync("git", ["--version"]);
require("node:net").connect({ host: "192.0.2.1", port: 9 }).on("error", () => {}).destroy();
try { fs.readFileSync(Buffer.from([0x52, 0xff])); } catch {}
${end}`;
  const shown = async (end) => {
    await rm(resolve(scratch, "ledger"), { recursive: true, force: true });
    spawnSync(process.execPath, ["-e", program(end)], {
      cwd: resolve(import.meta.dirname, "../../.."),
      env: environment(),
    });
    const [record] = await readCiTestSpool(resolve(scratch, "ledger"));
    const { inputs, reads, absent, listings, dependencies, host, external, notes } = record;
    const children = record.children.map(({ args }) => args);
    const reasons = [record.counts.host > 0, record.counts.external > 0, record.truncated];
    const facts = { inputs, reads, absent, listings, dependencies, host, external, notes };
    return { end: record.end, facts: { ...facts, children, reasons } };
  };
  const ended = await shown("");
  const killed = await shown('process.kill(process.pid, "SIGKILL");');
  expect([ended.end, killed.end]).toEqual(["exit", "journal"]);
  expect(killed.facts).toEqual(ended.facts);
  expect(killed.facts.external).toEqual(["192.0.2.1:9"]);
  expect(killed.facts.absent).toContain("scripts/quality/absent-journal-probe");
});

it("does not take a killed process for recorded when its journal could not be written", async () => {
  const ledger = JSON.stringify(resolve(scratch, "ledger/spool"));
  spawnSync(
    process.execPath,
    [
      "-e",
      `const fs = require("node:fs"); const [name] = fs.readdirSync(${ledger}).filter((each) => each.endsWith(".json"));
fs.mkdirSync(${ledger} + "/" + name + ".journal", { recursive: true });
fs.readFileSync("package.json"); process.kill(process.pid, "SIGKILL");`,
    ],
    { cwd: resolve(import.meta.dirname, "../../.."), env: environment() },
  );
  const [record] = await readCiTestSpool(resolve(scratch, "ledger"));
  expect(record).toMatchObject({ end: null, journaled: false });
});

it("names the child that a killed process was still waiting for", async () => {
  spawnSync(
    process.execPath,
    ["-e", `require("node:child_process").spawnSync("sh", ["-c", "kill -9 $PPID"]);`],
    { cwd: scratch, env: environment() },
  );
  const [record] = await readCiTestSpool(resolve(scratch, "ledger"));
  expect(record).toMatchObject({
    end: "journal",
    children: [{ command: "sh", cwd: "<unknown>", inherited: false, failed: false }],
  });
});
