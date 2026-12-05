import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { terminalContextWarmth } from "../src/terminal-context-warmth.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function directory() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-warmth-"));
  roots.push(root);
  return root;
}

const settle = () => new Promise((done) => setTimeout(done, 60));

/**
 * A stand-in warm whose start the test awaits directly. Its timers fire late on a loaded CI
 * runner, so a wait bounded by `vi.waitFor`'s one-second default timed out before warming began.
 */
function signalledWarm(run: (cwd: string) => Promise<void>) {
  let started!: () => void;
  const begun = new Promise<void>((done) => (started = done));
  return {
    begun,
    warm: (cwd: string) => {
      started();
      return run(cwd);
    },
  };
}

it("remembers the latest checkout, owner-only, and warms only it after a restart", async () => {
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  const first = terminalContextWarmth({ busy: () => false, warm: async () => undefined, file });
  for (const cwd of ["/a", "/b", "/c", "/b"]) first.served(cwd);
  // The writes follow one another; on a loaded host they take longer than any fixed wait.
  await vi.waitFor(
    async () =>
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        schemaVersion: 1,
        checkouts: ["/b"],
      }),
    { timeout: 5_000 },
  );
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  // A file an earlier release wrote lists four; only the most recent is the one in use.
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/c", "/d", "/e", "/b"] }));
  const warmed: string[] = [];
  const restarted = terminalContextWarmth({
    busy: () => false,
    warm: async (cwd) => void warmed.push(cwd),
    file,
    intervalMs: 3_600_000,
    quietMs: 10,
  });
  await restarted.start();
  await vi.waitFor(() => expect(warmed).toEqual(["/b"]), { timeout: 5_000 });
  restarted.stop();
});

it("warms nothing at a restart until requests have stopped for the quiet time", async () => {
  // On 2026-12-04 a server that replaced one mid-burst warmed four checkouts at once, about three
  // seconds of CPU, beside the hooks that kept arriving: they ran slower, and the next one left
  // work running past its drain, which replaced the server again.
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/repository"] }));
  let clock = 0;
  const warmed: string[] = [];
  const signal = signalledWarm(async (cwd) => void warmed.push(cwd));
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: signal.warm,
    file,
    now: () => clock,
    intervalMs: 10,
    quietMs: 1_000,
  });
  await warmth.start();
  await settle();
  expect(warmed).toEqual([]);
  clock = 900;
  await warmth.beforeRequest();
  clock = 1_500;
  await settle();
  expect(warmed).toEqual([]);
  clock = 2_000;
  await signal.begun;
  warmth.stop();
  expect(new Set(warmed)).toEqual(new Set(["/repository"]));
});

it("holds a request until the warming in flight finished, so the two never share the process", async () => {
  // A served hook applies its session's values to the whole process; warming must not run then.
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/repository"] }));
  let finishWarm!: () => void;
  const signal = signalledWarm(() => new Promise<void>((done) => (finishWarm = done)));
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: signal.warm,
    file,
    intervalMs: 3_600_000,
    quietMs: 10,
  });
  await warmth.start();
  await signal.begun;
  let admitted = false;
  const request = warmth.beforeRequest().then(() => (admitted = true));
  await settle();
  expect(admitted).toBe(false);
  finishWarm();
  await request;
  expect(admitted).toBe(true);
  warmth.stop();
});

it("lets a request stop waiting for warming that never ends, and says so", async () => {
  // A request that waited without a bound sat out its 20-second run limit, and the exit line
  // then blamed the hook instead of the warming.
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/repository"] }));
  const signal = signalledWarm(() => new Promise<void>(() => undefined));
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: signal.warm,
    file,
    intervalMs: 3_600_000,
    quietMs: 10,
    waitMs: 50,
  });
  await warmth.start();
  await signal.begun;
  expect(await warmth.beforeRequest()).toBe(false);
  warmth.stop();
});

it("warms the latest checkout while idle, never while a request holds the server", async () => {
  const root = await directory();
  let busy = true;
  const warmed: string[] = [];
  const warmth = terminalContextWarmth({
    busy: () => busy,
    warm: async (cwd) => void warmed.push(cwd),
    file: resolve(root, "context-warmth.json"),
    intervalMs: 10,
    quietMs: 0,
  });
  await warmth.start();
  warmth.served("/repository");
  await settle();
  expect(warmed).toEqual([]);
  busy = false;
  await settle();
  warmth.stop();
  expect(warmed.length).toBeGreaterThan(0);
  expect(new Set(warmed)).toEqual(new Set(["/repository"]));
});

it("lets a checkout go cold half an hour after its last request, and survives a failing warm", async () => {
  const root = await directory();
  let clock = 0;
  const warmed: string[] = [];
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: async (cwd) => {
      warmed.push(cwd);
      throw new Error("cannot prepare");
    },
    file: resolve(root, "context-warmth.json"),
    now: () => clock,
    intervalMs: 10,
    quietMs: 0,
  });
  await warmth.start();
  warmth.served("/old");
  await settle();
  expect(warmed.length).toBeGreaterThan(0);
  clock += 30 * 60_000 + 1;
  warmed.length = 0;
  await settle();
  warmth.stop();
  expect(warmed).toEqual([]);
});

it("starts with nothing remembered when the file is missing or malformed", async () => {
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, "{not json");
  const warmed: string[] = [];
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: async (cwd) => void warmed.push(cwd),
    file,
    intervalMs: 3_600_000,
  });
  await warmth.start();
  warmth.stop();
  expect(warmed).toEqual([]);
});
