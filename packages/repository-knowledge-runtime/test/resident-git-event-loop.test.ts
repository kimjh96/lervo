import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";
import { measureProcessCost, sha256 } from "@lervo/repository-knowledge";

import { cycleScopedConvergenceDiscovery } from "../src/baseline.js";
import { residentFingerprint } from "../src/resident-fingerprint.js";
import {
  captureConvergenceSources,
  captureConvergenceSourcesWithChangedPaths,
} from "../src/source-capture.js";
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

/**
 * A Git that answers only after a timer of this process releases it. A caller that blocks the event
 * loop can never release it, so its Git gives up and fails.
 */
async function gitReleasedByThisProcess(onCommand: (args: string) => Promise<void> | void) {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-held-git-"));
  const gates = resolve(directory, "gates");
  const bin = resolve(directory, "bin");
  await mkdir(gates);
  await mkdir(bin);
  const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  await writeFile(
    resolve(bin, "git"),
    `#!/bin/sh
printf '%s' "$*" > '${gates}'/$$.tmp && mv '${gates}'/$$.tmp '${gates}'/$$.asked
tries=0
while [ ! -e '${gates}'/$$.released ]; do
  tries=$((tries + 1))
  [ "$tries" -gt 300 ] && exit 75
  sleep 0.01
done
exec '${real}' "$@"
`,
  );
  await chmod(resolve(bin, "git"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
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
    process.env.PATH = path;
    await releasing;
    await rm(directory, { recursive: true, force: true });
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
  expect(commands).toHaveLength(5);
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
  let heads = 0;
  await gitReleasedByThisProcess(async (args) => {
    // The capture asks for HEAD before its sources and again after it has read them all.
    if (args.endsWith(" rev-parse HEAD") && args.startsWith(`-C ${f.root}`) && ++heads === 2)
      await writeFile(resolve(f.root, "README.md"), edited);
  });
  const baseline = await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
  expect(heads).toBeGreaterThanOrEqual(4);
  expect(baseline.sources.find((source) => source.path === "README.md")?.contentHash).toBe(
    sha256(edited),
  );
}, 60_000);
