// A served tool hook times its memory selection with the process's clocks (ADR-0726), so warming
// must never run in the process while the hook does. Bora asked (#1393) whether a hook that waits
// on warming past its five seconds runs beside it; it does not: the run is refused before the hook
// starts, and the launcher then decides a claim in its own process, which never warms.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import type { KnowledgeStoreKeeper } from "@lervo/project-storage";

import type { TerminalContextRequest } from "../src/terminal-context-request.js";

let warmingRuns = false;
const hookSaw: boolean[] = [];
vi.mock("../src/terminal-context-served-hook.js", () => ({
  runServedTerminalHook: vi.fn(async () => {
    hookSaw.push(warmingRuns);
    return { stdout: "{}\n", stderr: "", exitCode: 0 };
  }),
}));

const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");
/** The hook is a stand-in here, so no store is opened. */
const noStores: KnowledgeStoreKeeper = {
  open: () => Promise.reject(new Error("no store")),
  close: () => Promise.resolve(),
};
const { servedTerminalContextWarmRunner } = await import("../src/terminal-context-serve.js");
const { TerminalContextRunBlocked } = await import("../src/terminal-context-serving.js");
const { terminalContextWarmth } = await import("../src/terminal-context-warmth.js");

const roots: string[] = [];
afterEach(async () => {
  warmingRuns = false;
  hookSaw.length = 0;
  vi.mocked(runServedTerminalHook).mockClear();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A server's warmth whose warming of the remembered checkout ends only when `finish` runs. */
async function warmingInFlight(waitMs: number) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-warming-"));
  roots.push(root);
  const file = resolve(root, "context-warmth.json");
  await writeFile(file, JSON.stringify({ schemaVersion: 1, checkouts: ["/repository"] }));
  let finish!: () => void;
  let started!: () => void;
  const warmingStarted = new Promise<void>((done) => (started = done));
  const warmth = terminalContextWarmth({
    busy: () => false,
    warm: () => {
      warmingRuns = true;
      started();
      return new Promise<void>((done) => {
        finish = () => {
          warmingRuns = false;
          done();
        };
      });
    },
    file,
    intervalMs: 3_600_000,
    quietMs: 10,
    waitMs,
  });
  await warmth.start();
  await warmingStarted;
  return { warmth, finish: () => finish() };
}

const toolRequest = {
  version: 1,
  kind: "tool",
  runtime: `sha256:${"0".repeat(64)}`,
  cwd: "/repository",
  args: [],
  environment: {},
  elapsed: 0,
  input: "{}",
} as unknown as TerminalContextRequest;

it("refuses a tool hook whose wait for warming ran out, before the hook chose any memory", async () => {
  const { warmth, finish } = await warmingInFlight(50);
  // The server runs what this gives it: a runner without its admission would run the hook at once.
  const { admit } = servedTerminalContextWarmRunner("/store", warmth, noStores);
  const refused = await admit().then(
    () => null,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(TerminalContextRunBlocked);
  expect((refused as InstanceType<typeof TerminalContextRunBlocked>).running).toEqual(["warming"]);
  // The hook never started, so no memory selection was timed while warming still ran.
  expect(runServedTerminalHook).not.toHaveBeenCalled();
  expect(warmingRuns).toBe(true);
  finish();
  warmth.stop();
});

it("admits a tool hook only once warming ended, and leaves the wait out of the client's part", async () => {
  const { warmth, finish } = await warmingInFlight(60_000);
  // Serving runs the hook only after admission (terminal-context-serving.ts).
  const { admit, run } = servedTerminalContextWarmRunner("/store", warmth, noStores);
  const answer = admit().then(() => run(toolRequest));
  await new Promise((done) => setTimeout(done, 30));
  expect(runServedTerminalHook).not.toHaveBeenCalled();
  finish();
  await answer;
  // The hook ran alone: warming had ended when it started.
  expect(hookSaw).toEqual([false]);
  // The client's part is what it spent before connecting; the wait is timed by serving instead.
  expect(vi.mocked(runServedTerminalHook).mock.calls[0]![0].elapsed).toBe(0);
  warmth.stop();
});

it("remembers the checkout a served prompt or Stop ran in, and never a tool call's", async () => {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-serve-warming-"));
  roots.push(root);
  const file = resolve(root, "context-warmth.json");
  const warmth = terminalContextWarmth({ busy: () => false, warm: async () => {}, file });
  const { run } = servedTerminalContextWarmRunner("/store", warmth, noStores);
  // The server warms the checkout it remembers once requests stop, so the next prompt is fast.
  const remembered = async (kind: string, cwd: string) => {
    await run({ ...toolRequest, kind, cwd } as TerminalContextRequest);
    await warmth.written();
    return (JSON.parse(await readFile(file, "utf8")) as { checkouts: string[] }).checkouts;
  };
  expect(await remembered("prompt", "/prompted")).toEqual(["/prompted"]);
  expect(await remembered("tool", "/tool-only")).toEqual(["/prompted"]);
  expect(await remembered("stop", "/stopped")).toEqual(["/stopped"]);
  expect(runServedTerminalHook).toHaveBeenCalledTimes(3);
  warmth.stop();
});
