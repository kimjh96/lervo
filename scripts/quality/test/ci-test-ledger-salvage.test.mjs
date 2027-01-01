import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readCiTestLedgerFiles } from "../lib/ci-test-ledger-read.mjs";
import {
  readCiTestLedgerResultLines,
  salvageCiTestLedger,
} from "../lib/ci-test-ledger-salvage.mjs";

const toolchain = { digest: `sha256:${"a".repeat(64)}`, components: { lockfile: "sha256:lock" } };
const result = (file, outcome = "passed") => ({
  file,
  result: outcome,
  tests: { passed: outcome === "passed" ? 1 : 0, failed: outcome === "failed" ? 1 : 0 },
  durationMs: 10,
  collectMs: 5,
});

describe("result lines", () => {
  it("drops only a last line cut off mid-write", () => {
    const first = JSON.stringify(result("a.test.ts"));
    expect(readCiTestLedgerResultLines("")).toEqual([]);
    expect(readCiTestLedgerResultLines(`${first}\n`)).toEqual([result("a.test.ts")]);
    expect(readCiTestLedgerResultLines(`${first}\n{"file":"b.te`)).toEqual([result("a.test.ts")]);
    expect(() => readCiTestLedgerResultLines(`{"file":\n${first}\n`)).toThrow(
      "ci_test_ledger_results_unreadable",
    );
  });
});

describe("salvage", () => {
  let root;
  let directory;
  beforeEach(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-ci-ledger-salvage-"));
    directory = resolve(root, ".ledger");
    await writeFile(resolve(root, "a.test.ts"), "a\n");
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    git("add", "a.test.ts");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "fixture");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const start = async () => {
    await mkdir(directory, { recursive: true });
    await writeFile(
      resolve(directory, "start.json"),
      JSON.stringify({ toolchain, shard: { index: 2, count: 4 } }),
    );
  };
  const ledger = async () =>
    JSON.parse(await readFile(resolve(directory, "ledger/ledger-shard-2-of-4.json"), "utf8"));

  it("writes nothing without the shard's start, so the shard keeps no ledger", async () => {
    expect(await salvageCiTestLedger({ root, directory })).toEqual({ status: "no_start" });
  });

  it("leaves a ledger the reporter already wrote", async () => {
    await mkdir(resolve(directory, "ledger"), { recursive: true });
    await writeFile(resolve(directory, "ledger/ledger-shard-2-of-4.json"), "{}\n");
    expect(await salvageCiTestLedger({ root, directory })).toEqual({ status: "not_needed" });
  });

  it.each([
    ["passed", true, "marked", true],
    ["failed", true, "not_needed", undefined],
    ["passed", false, "not_needed", undefined],
  ])(
    "marks a written ledger whose only file %s, with the tests' step failed: %s",
    async (outcome, testsFailed, status, unnamedFailure) => {
      await mkdir(resolve(directory, "ledger"), { recursive: true });
      const written = { paths: ["a"], files: [result("a.test.ts", outcome)] };
      await writeFile(
        resolve(directory, "ledger/ledger-shard-2-of-4.json"),
        JSON.stringify(written),
      );
      expect(await salvageCiTestLedger({ root, directory, testsFailed })).toEqual({ status });
      expect(await ledger()).toEqual({ ...written, unnamedFailure });
    },
  );

  it("writes a partial ledger whose every file carries the shard's G and time", async () => {
    await start();
    await writeFile(
      resolve(directory, "results.jsonl"),
      `${JSON.stringify(result("a.test.ts", "failed"))}\n{"file":"b.te`,
    );
    const salvaged = await salvageCiTestLedger({ root, directory });
    expect(salvaged.status).toBe("written");
    expect(salvaged.summary).toMatch(/^CI test ledger \(partial\): 1 files/u);
    const written = await ledger();
    expect(written).toMatchObject({ partial: true, toolchain, run: { shard: { index: 2 } } });
    const files = readCiTestLedgerFiles(written);
    expect(files).toEqual([
      expect.objectContaining({
        file: "a.test.ts",
        result: "failed",
        partial: true,
        toolchainDigest: toolchain.digest,
      }),
    ]);
    expect(Number.isFinite(files[0].observedAt)).toBe(true);
  });

  it("maps every file the schema generator left, nested ones included, but not its staging", async () => {
    await start();
    const generated = resolve(root, "packages/schemas/dist/generated");
    await mkdir(resolve(generated, "by-name"), { recursive: true });
    await mkdir(resolve(generated, ".generation"), { recursive: true });
    await writeFile(
      resolve(generated, "manifest.json"),
      JSON.stringify({ inputs: [["packages/schemas/src/event.ts", "sha256:1"]] }),
    );
    for (const path of ["validators.js", "by-name/event.js", ".generation/event.js"]) {
      await writeFile(resolve(generated, path), "export {};\n");
    }
    const read = ["validators.js", "by-name/event.js", ".generation/event.js"].map(
      (path) => `packages/schemas/dist/generated/${path}`,
    );
    await mkdir(resolve(directory, "spool"), { recursive: true });
    await writeFile(
      resolve(directory, "spool/100.json"),
      JSON.stringify({
        pid: 100,
        ppid: 1,
        threadId: 0,
        role: "worker",
        invocation: [],
        file: "a.test.ts",
        end: "exit",
        inputs: read,
        modules: [],
        absent: [],
        listings: {},
        writes: [],
        trees: [],
        dependencies: [],
        host: [],
        children: [],
        external: [],
      }),
    );
    await writeFile(
      resolve(directory, "results.jsonl"),
      `${JSON.stringify(result("a.test.ts"))}\n`,
    );
    expect((await salvageCiTestLedger({ root, directory })).status).toBe("written");
    const written = await ledger();
    const name = (index) => written.paths[index];
    expect(
      Object.fromEntries(written.buildOutputs.map(({ output, via }) => [name(output), via])),
    ).toEqual({
      "packages/schemas/dist/generated/validators.js": "schema_validator_manifest",
      "packages/schemas/dist/generated/by-name/event.js": "schema_validator_manifest",
    });
    expect(written.unmappedBuildOutputs.map(name)).toEqual([
      "packages/schemas/dist/generated/.generation/event.js",
    ]);
  });

  it("fails when the schema generator's directory cannot be listed, instead of mapping nothing", async () => {
    await start();
    await mkdir(resolve(root, "packages/schemas/dist"), { recursive: true });
    await writeFile(resolve(root, "packages/schemas/dist/generated"), "not a directory\n");
    await expect(salvageCiTestLedger({ root, directory })).rejects.toMatchObject({
      code: "ENOTDIR",
    });
  });

  it("reads a partial ledger without results as an empty record, not a missing ledger", async () => {
    await start();
    expect((await salvageCiTestLedger({ root, directory })).status).toBe("written");
    const written = await ledger();
    expect(written.partial).toBe(true);
    expect(readCiTestLedgerFiles(written)).toEqual([]);
  });
});
