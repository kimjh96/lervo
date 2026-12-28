import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";
import {
  measureProcessCost,
  sha256,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import { cycleScopedConvergenceDiscovery } from "../src/baseline.js";
import { assertConvergenceSourceCurrent } from "../src/convergence-source-fence.js";
import { residentFingerprint } from "../src/resident-fingerprint.js";
import {
  captureConvergenceSources,
  captureConvergenceSourcesWithChangedPaths,
} from "../src/source-capture.js";
import { exactConvergenceSourceObservation } from "../src/source-observation.js";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";
import { fixture } from "./fixture.js";

/** How many sources the captures under test have opened, counted at the file boundary. */
const observed = vi.hoisted(() => ({ sources: 0 }));
vi.mock("../src/source-file.js", async (original) => {
  const actual = await original<typeof import("../src/source-file.js")>();
  return {
    ...actual,
    ordinaryConvergenceSourcePath: (root: string, path: string) => {
      observed.sources += 1;
      return actual.ordinaryConvergenceSourcePath(root, path);
    },
  };
});

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function repository() {
  const f = await fixture(true);
  cleanups.push(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  return f;
}

/** What one capture asks Git for, in order; the root and the lock flag stand before the command. */
const CAPTURE_COMMANDS = ["rev-parse", "ls-files", "status"];
const gitCommand = (args: string) =>
  args.split(" ").filter((word) => word !== "--no-optional-locks")[2];

/** Puts a `git` with this shell body first on PATH; `real` is the Git it stands in front of. */
async function gitInFront(body: (directory: string, real: string) => string) {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-front-git-"));
  const bin = resolve(directory, "bin");
  await mkdir(bin);
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  await writeFile(resolve(bin, "git"), `#!/bin/sh\n${body(directory, real)}`);
  await chmod(resolve(bin, "git"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  const restore = async () => {
    process.env.PATH = path;
    await rm(directory, { recursive: true, force: true });
  };
  return { directory, restore };
}

/**
 * A Git that answers only after a timer of this process releases it. A caller that blocks the event
 * loop can never release it, so its Git gives up and fails.
 */
async function gitReleasedByThisProcess(onCommand: (args: string) => Promise<void> | void) {
  const { directory, restore } = await gitInFront((held, real) => {
    const gates = resolve(held, "gates");
    return `printf '%s' "$*" > '${gates}'/$$.tmp && mv '${gates}'/$$.tmp '${gates}'/$$.asked
tries=0
while [ ! -e '${gates}'/$$.released ]; do
  tries=$((tries + 1))
  [ "$tries" -gt 300 ] && exit 75
  sleep 0.01
done
exec '${real}' "$@"
`;
  });
  const gates = resolve(directory, "gates");
  await mkdir(gates);
  const commands: string[] = [];
  const answered = new Set<string>();
  let releasing = Promise.resolve();
  const timer = setInterval(() => {
    releasing = releasing.then(async () => {
      for (const name of await readdir(gates)) {
        if (!name.endsWith(".asked") || answered.has(name)) continue;
        answered.add(name);
        const args = await readFile(resolve(gates, name), "utf8");
        commands.push(args);
        await onCommand(args);
        await writeFile(resolve(gates, name.replace(".asked", ".released")), "");
      }
    });
  }, 5);
  cleanups.push(async () => {
    clearInterval(timer);
    await releasing;
    await restore();
  });
  return commands;
}

it("reads the change fence while a slow Git leaves the event loop free (ADR-0894)", async () => {
  const f = await repository();
  const input = {
    repositoryRoot: f.root,
    events: f.events,
    wakeOffsetMilliseconds: 0,
    owner: null,
  };
  const direct = await residentFingerprint(input);
  const commands = await gitReleasedByThisProcess(() => undefined);
  const held = await measureProcessCost(() => residentFingerprint(input));
  expect(held.value.sourceDigest).toBe(direct.sourceDigest);
  // The index is as the first look left it, so the hidden paths are not listed again (ADR-1051).
  expect(held.cost.scopes.fingerprint?.gitProcesses).toEqual({ "rev-parse": 1, status: 1 });
  expect(commands.map((args) => args.split(" ")[3])).toEqual(["rev-parse", "status"]);
});

it("captures discovery's sources while a slow Git leaves the event loop free (ADR-0894)", async () => {
  const f = await repository();
  await writeFile(resolve(f.root, "docs/specs/new.md"), "# New\n");
  const exact = captureConvergenceSources(f.root, "policy");
  const commands = await gitReleasedByThisProcess(() => undefined);
  const awaited = await captureConvergenceSourcesWithChangedPaths(f.root, "policy");
  expect(awaited.capture).toEqual(exact);
  expect(awaited.changedPaths).toContain("docs/specs/new.md");
  expect(commands.map(gitCommand)).toEqual(CAPTURE_COMMANDS);
});

it("refuses a capture whose HEAD moved while it read its sources", async () => {
  const f = await repository();
  // Found before a slow Git stands in front of it.
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  const git = (...args: string[]) =>
    execFileSync(real, ["-C", f.root, ...args], { encoding: "utf8" }).trim();
  const head = git("rev-parse", "HEAD");
  const capture = async (move: boolean) => {
    const commands = await gitReleasedByThisProcess((args) => {
      if (move && args.includes(" ls-files "))
        git("commit", "--quiet", "--allow-empty", "--no-verify", "--message", "Moved");
    });
    const outcome = await captureConvergenceSourcesWithChangedPaths(f.root, "policy").then(
      (captured) => captured.capture.head,
      (error: unknown) => (error as { code: string }).code,
    );
    return { outcome, asked: commands.length };
  };
  expect(await capture(false)).toEqual({ outcome: head, asked: 3 });
  expect(await capture(true)).toEqual({ outcome: "source_bytes_changed", asked: 3 });
});

it("checks and binds evidence while a slow Git leaves the event loop free (ADR-0976)", async () => {
  const f = await repository();
  const observation = exactConvergenceSourceObservation(f.root);
  const exact = observation.exact("policy");
  const commands = await gitReleasedByThisProcess(() => undefined);
  expect(await observation.current("policy")).toEqual(exact);
  expect(await observation.evidence("policy")).toEqual(exact);
  // Each check observes the repository afresh.
  expect(commands.map(gitCommand)).toEqual([...CAPTURE_COMMANDS, ...CAPTURE_COMMANDS]);
});

it("refuses a decision check whose work was cancelled while it captured (ADR-0976)", async () => {
  const f = await repository();
  const snapshotHash = captureConvergenceSources(f.root, "policy").snapshotHash;
  const state = {
    baseline: { policyHash: "policy" },
    snapshotHash,
    stageData: {},
  } as unknown as KnowledgeConvergenceInput;
  const check = (signal: AbortSignal) =>
    assertConvergenceSourceCurrent(
      { storage: f.storage, signal } as unknown as ConvergenceRuntimeContext,
      state,
    );
  await check(new AbortController().signal);
  const cancelled = new AbortController();
  await gitReleasedByThisProcess(() => cancelled.abort());
  await expect(check(cancelled.signal)).rejects.toMatchObject({ code: "knowledge_cancelled" });
});

it("gives other work a turn at least every 64 captured sources (ADR-0894)", async () => {
  const f = await repository();
  for (let index = 0; index < 200; index++)
    await writeFile(resolve(f.root, `docs/specs/many-${index}.md`), `# Many ${index}\n`);
  observed.sources = 0;
  let last = 0;
  let longest = 0;
  let running = true;
  const count = () => {
    longest = Math.max(longest, observed.sources - last);
    last = observed.sources;
  };
  const turn = () => {
    count();
    if (running) setImmediate(turn);
  };
  setImmediate(turn);
  await captureConvergenceSourcesWithChangedPaths(f.root, "policy");
  running = false;
  // What was read since the last turn counts too: a capture that never yields reads it all here.
  count();
  expect(observed.sources).toBeGreaterThanOrEqual(200);
  // Each source may open its path twice: once for its metadata and once to read it.
  expect(longest).toBeLessThanOrEqual(128);
});

it("captures again when a source changes after it was read (ADR-0894)", async () => {
  const f = await repository();
  const edited = "# Repository\n\nEdited while the capture ran.\n";
  let closings = 0;
  await gitReleasedByThisProcess(async (args) => {
    // The capture asks for the status after it has read all its sources.
    if (args.startsWith(`-C ${f.root} --no-optional-locks status `) && ++closings === 1)
      await writeFile(resolve(f.root, "README.md"), edited);
  });
  const baseline = await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
  expect(closings).toBeGreaterThanOrEqual(2);
  expect(baseline.sources.find((source) => source.path === "README.md")?.contentHash).toBe(
    sha256(edited),
  );
}, 60_000);

it("names a Git failure at every awaited question, as the blocking capture does (ADR-0894)", async () => {
  const f = await repository();
  // Edited again after it was staged, so the closing status leaves the comparison to a diff.
  await writeFile(resolve(f.root, "README.md"), "# Staged\n");
  execFileSync("git", ["-C", f.root, "add", "README.md"]);
  await writeFile(resolve(f.root, "README.md"), "# Edited again\n");
  // HEAD, the listing, the closing status, and the comparison with HEAD.
  for (const failing of [1, 2, 3, 4]) {
    const { directory, restore } = await gitInFront(
      (counted, real) => `echo asked >> '${counted}/asked'
[ "$(grep -c asked '${counted}/asked')" -eq ${failing} ] && exit 128
exec '${real}' "$@"
`,
    );
    const asked = resolve(directory, "asked");
    const unavailable = {
      code: "knowledge_job_source_unavailable",
      cause: expect.objectContaining({ cmd: expect.stringContaining("git") }) as unknown,
    };
    try {
      await expect(
        captureConvergenceSourcesWithChangedPaths(f.root, "policy"),
        `question ${failing}`,
      ).rejects.toMatchObject(unavailable);
      // It stops at the failure instead of asking on with an answer it never got.
      expect((await readFile(asked, "utf8")).trim().split("\n")).toHaveLength(failing);
      await rm(asked);
      expect(() => captureConvergenceSources(f.root, "policy"), `question ${failing}`).toThrow(
        expect.objectContaining({ code: unavailable.code }) as Error,
      );
    } finally {
      await restore();
    }
  }
});
