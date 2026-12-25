import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { readableEventSchemaVersions } from "@lervo/event-contract";
import { applyInitPlan, createInitPlan, defaultEventWriterCoordinate } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { runEventContractCommand } from "../src/event-contract-command.js";
import { createRepositoryReadProbe } from "../src/host-repository-read-probe.js";

const projectId = "prj_readprobe1";
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function directory(): Promise<string> {
  const path = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-read-probe-")));
  directories.push(path);
  return path;
}

async function repository(): Promise<string> {
  const root = await directory();
  const now = new Date("2026-12-23T00:00:00.000Z");
  await applyInitPlan(await createInitPlan({ root, projectId, now }));
  return root;
}

/** An install whose `lervo` runs `body`. */
async function install(body: string): Promise<string> {
  const executable = resolve(await directory(), "lervo");
  await writeFile(executable, `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
  return executable;
}

/** An install that answers with what this release's own command answers for `root`. */
async function installAnsweringAsThisRelease(root: string): Promise<string> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const exitCode = await runEventContractCommand(["status", "--root", root, "--json"], {
    cwd: root,
    stdout: (text) => stdout.push(text),
    stderr: (text) => stderr.push(text),
  });
  return install(
    `process.stdout.write(${JSON.stringify(stdout.join(""))});
     process.stderr.write(${JSON.stringify(stderr.join(""))});
     process.exitCode = ${exitCode};`,
  );
}

describe("createRepositoryReadProbe", () => {
  const probe = createRepositoryReadProbe(process.env);

  it("reads this release's answers for a readable, a newer, and an absent store", async () => {
    const root = await repository();
    expect(await probe(await installAnsweringAsThisRelease(root), root)).toEqual({
      kind: "readable",
    });

    await mkdir(resolve(root, ".lervo/data"), { recursive: true });
    await writeFile(
      resolve(root, ".lervo/data/event-contract.json"),
      JSON.stringify({
        ...defaultEventWriterCoordinate(projectId),
        selectedEventSchemaVersion: Math.max(...readableEventSchemaVersions) + 1,
      }),
    );
    expect(await probe(await installAnsweringAsThisRelease(root), root)).toEqual({
      kind: "refused",
      code: "event_writer_schema_newer",
    });

    const empty = await directory();
    expect(await probe(await installAnsweringAsThisRelease(empty), empty)).toEqual({
      kind: "absent",
    });
  });

  it("asks the install's own status command and starts no startup effects", async () => {
    const executable = await install(
      `const asked = process.argv.slice(2).join(" ");
       const expected = "event-contract status --root /repositories/one --json";
       if (asked !== expected || process.env.LERVO_STARTUP_EFFECTS !== "skip") process.exit(2);
       console.log(JSON.stringify({ coordinate: { selectedEventSchemaVersion: 30 } }));`,
    );
    expect(await probe(executable, "/repositories/one")).toEqual({ kind: "readable" });
  });

  it.each([
    ["text on success", `console.log("Event writer: schema version 30");`],
    ["JSON without a version", `console.log("{}");`],
    ["JSON null", `console.log("null");`],
    ["a failure without a code", `console.error("Something broke"); process.exitCode = 1;`],
    ["a code with another exit", `console.error("not_initialized: x"); process.exitCode = 2;`],
    ["a death by signal", `process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 1000);`],
  ])("does not take %s for an answer", async (_case, body) => {
    expect(await probe(await install(body), "/repositories/one")).toEqual({ kind: "unanswered" });
  });

  it("does not take an install that cannot start, or a stopped question, for an answer", async () => {
    const missing = resolve(await directory(), "lervo");
    expect(await probe(missing, "/repositories/one")).toEqual({ kind: "unanswered" });
    const stop = new AbortController();
    const asked = probe(
      await install("setInterval(() => {}, 1000);"),
      "/repositories/one",
      stop.signal,
    );
    stop.abort();
    expect(await asked).toEqual({ kind: "unanswered" });
  });

  it("stops asking an install that does not answer in time", async () => {
    const impatient = createRepositoryReadProbe(process.env, 200);
    const silent = await install("setInterval(() => {}, 1000);");
    expect(await impatient(silent, "/repositories/one")).toEqual({ kind: "unanswered" });
  });
});
