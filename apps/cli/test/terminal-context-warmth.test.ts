import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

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

/** A promise kept the first time `mark` runs, so a test waits for an event and never for a clock. */
function firstCall(): { called: Promise<void>; mark: () => void } {
  let mark!: () => void;
  const called = new Promise<void>((done) => (mark = done));
  return { called, mark };
}

it("remembers the latest checkout, owner-only, and warms only it after a restart", async () => {
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  const first = terminalContextWarmth({ busy: () => false, warm: async () => undefined, file });
  for (const cwd of ["/a", "/b", "/c", "/b"]) first.served(cwd);
  // The writes follow one another; on a loaded host they take longer than any fixed wait.
  await first.written();
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ schemaVersion: 1, checkouts: ["/b"] });
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  // A file an earlier release wrote lists four; only the most recent is the one in use.
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/c", "/d", "/e", "/b"] }));
  const warmed: string[] = [];
  const restartedWarm = firstCall();
  const restarted = terminalContextWarmth({
    busy: () => false,
    warm: async (cwd) => {
      warmed.push(cwd);
      restartedWarm.mark();
    },
    file,
    intervalMs: 3_600_000,
    quietMs: 10,
  });
  await restarted.start();
  await restartedWarm.called;
  restarted.stop();
  expect(warmed).toEqual(["/b"]);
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
  const firstWarm = firstCall();
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: async (cwd) => {
      warmed.push(cwd);
      firstWarm.mark();
    },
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
  await firstWarm.called;
  warmth.stop();
  expect(new Set(warmed)).toEqual(new Set(["/repository"]));
});

it("holds a request until the warming in flight finished, so the two never share the process", async () => {
  // A served hook applies its session's values to the whole process; warming must not run then.
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/repository"] }));
  let finishWarm!: () => void;
  const warmStarted = firstCall();
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: () => {
      warmStarted.mark();
      return new Promise<void>((done) => (finishWarm = done));
    },
    file,
    intervalMs: 3_600_000,
    quietMs: 10,
  });
  await warmth.start();
  await warmStarted.called;
  let admitted = false;
  const request = warmth.beforeRequest().then(() => (admitted = true));
  await settle();
  expect(admitted).toBe(false);
  finishWarm();
  await request;
  expect(admitted).toBe(true);
  warmth.stop();
});

it("checks again when its first timer fires a moment before the quiet time has passed", async () => {
  // A 10 ms timer can fire when the clock shows 9 ms. The first check then saw no quiet time and
  // left the next one to the interval, a minute in production and an hour here.
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/repository"] }));
  // The first check, however many times it reads the clock, sees 9 ms; time then moves on.
  let started = false;
  let early = 2;
  const firstWarm = firstCall();
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: async () => firstWarm.mark(),
    file,
    now: () => (!started ? 0 : early-- > 0 ? 9 : 10),
    intervalMs: 3_600_000,
    quietMs: 10,
  });
  await warmth.start();
  started = true;
  await firstWarm.called;
  warmth.stop();
});

it("leaves a first check that a request beat to the minute's check, as before", async () => {
  // Only a timer that fired early checks again; a request since the server listened restarts the
  // quiet time, and the interval finds the next one (ADR-0722).
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/repository"] }));
  // A request at 5 ms; the first check sees 8 ms, and later reads are long past the quiet time,
  // so any check after the first would warm.
  let clock = 0;
  let firstReads = 3;
  const warmed: string[] = [];
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: async (cwd) => void warmed.push(cwd),
    file,
    now: () => (clock < 8 ? clock : firstReads-- > 0 ? 8 : 20),
    intervalMs: 3_600_000,
    quietMs: 10,
  });
  await warmth.start();
  clock = 5;
  await warmth.beforeRequest();
  clock = 8;
  await settle();
  warmth.stop();
  expect(warmed).toEqual([]);
});

it("lets a request stop waiting for warming that never ends, and says so", async () => {
  // A request that waited without a bound sat out its 20-second run limit, and the exit line
  // then blamed the hook instead of the warming.
  const root = await directory();
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/repository"] }));
  const warmStarted = firstCall();
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: () => {
      warmStarted.mark();
      return new Promise<void>(() => undefined);
    },
    file,
    intervalMs: 3_600_000,
    quietMs: 10,
    waitMs: 50,
  });
  await warmth.start();
  await warmStarted.called;
  expect(await warmth.beforeRequest()).toBe(false);
  warmth.stop();
});

it("warms the latest checkout while idle, never while a request holds the server", async () => {
  const root = await directory();
  let busy = true;
  const warmed: string[] = [];
  const warmedOnce = firstCall();
  const warmth = terminalContextWarmth({
    busy: () => busy,
    warm: async (cwd) => {
      warmed.push(cwd);
      warmedOnce.mark();
    },
    file: resolve(root, "context-warmth.json"),
    intervalMs: 10,
    quietMs: 0,
  });
  await warmth.start();
  warmth.served("/repository");
  await settle();
  expect(warmed).toEqual([]);
  busy = false;
  await warmedOnce.called;
  warmth.stop();
  expect(new Set(warmed)).toEqual(new Set(["/repository"]));
});

it("lets a checkout go cold half an hour after its last request, and survives a failing warm", async () => {
  const root = await directory();
  let clock = 0;
  const warmed: string[] = [];
  const firstWarm = firstCall();
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: async (cwd) => {
      warmed.push(cwd);
      firstWarm.mark();
      throw new Error("cannot prepare");
    },
    file: resolve(root, "context-warmth.json"),
    now: () => clock,
    intervalMs: 10,
    quietMs: 0,
  });
  await warmth.start();
  warmth.served("/old");
  await firstWarm.called;
  expect(warmed).toContain("/old");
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
