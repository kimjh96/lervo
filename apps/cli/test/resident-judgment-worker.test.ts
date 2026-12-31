import { EventEmitter } from "node:events";

import type { RunResidentJudgment } from "@lervo/repository-knowledge-runtime";
import { afterEach, expect, it, vi } from "vitest";

import {
  ABANDONED_JUDGMENT_MILLISECONDS,
  serveResidentJudgments,
  type JudgmentMessage,
} from "../src/resident-judgment-worker.js";
import type { ResidentChannel } from "../src/resident-process.js";

function resident() {
  const events = new EventEmitter();
  const told: JudgmentMessage[] = [];
  const channel = Object.assign(events, {
    send: (message: JudgmentMessage) => {
      told.push(message);
      return true;
    },
  }) as unknown as ResidentChannel;
  const ask = (id: number, repositoryRoot: string) =>
    events.emit("message", {
      id,
      kind: "memory_canon",
      call: { repositoryRoot, provider: "claude" },
    });
  return { events, told, channel, ask };
}
type Judge = (...asked: Parameters<RunResidentJudgment>) => Promise<null>;

/** Passes that end only when the test says so, or give way at once when their signal aborts. */
function passes() {
  const ends = new Map<string, (error?: unknown) => void>();
  const stopped: string[] = [];
  const judge = ((_kind, { repositoryRoot }, { signal, onFailure }) =>
    new Promise<null>((resolve, reject) => {
      if (repositoryRoot === "/unkept") onFailure(new TypeError("not kept"));
      ends.set(repositoryRoot, (error) => (error === undefined ? resolve(null) : reject(error)));
      signal.addEventListener("abort", () => {
        stopped.push(repositoryRoot);
        if (repositoryRoot !== "/stuck") resolve(null);
      });
    })) satisfies Judge as unknown as RunResidentJudgment;
  return { ends, stopped, judge };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
afterEach(() => vi.useRealTimers());

it("runs the passes beside each other and answers each when it ended", async () => {
  const { events, told, channel, ask } = resident();
  const { ends, judge } = passes();
  const served = serveResidentJudgments(judge, channel);
  ask(1, "/slow");
  ask(2, "/unkept");
  ask(3, "/fails");
  expect([...ends.keys()]).toEqual(["/slow", "/unkept", "/fails"]);
  ends.get("/unkept")!();
  await settle();
  ends.get("/fails")!(Object.assign(new Error("no file"), { code: "ENOENT" }));
  await settle();
  ends.get("/slow")!();
  await settle();
  expect(told).toEqual([
    { id: 2, reported: expect.objectContaining({ name: "TypeError", message: "not kept" }) },
    { id: 2, ok: true, result: null },
    { id: 3, ok: false, failure: expect.objectContaining({ code: "ENOENT" }) },
    { id: 1, ok: true, result: null },
  ]);
  events.emit("disconnect");
  await served;
});

it("gives up the pass its resident gave up, and no other", async () => {
  const { events, told, channel, ask } = resident();
  const { ends, stopped, judge } = passes();
  const served = serveResidentJudgments(judge, channel);
  ask(1, "/a");
  ask(2, "/b");
  events.emit("message", { id: 1, abandoned: true });
  // One that already ended is given up by a message that crossed its answer.
  events.emit("message", { id: 9, abandoned: true });
  await settle();
  expect(stopped).toEqual(["/a"]);
  expect(told).toEqual([{ id: 1, ok: true, result: null }]);
  ends.get("/b")!();
  await settle();
  events.emit("disconnect");
  await served;
  expect(stopped).toEqual(["/a"]);
});

it("gives up every pass once the resident is gone, and waits no longer than it may", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { events, channel, ask } = resident();
  const { stopped, judge } = passes();
  const served = vi.fn();
  const serving = serveResidentJudgments(judge, channel).then(served);
  ask(1, "/a");
  ask(2, "/stuck");
  events.emit("disconnect");
  await settle();
  expect(stopped).toEqual(["/a", "/stuck"]);
  vi.advanceTimersByTime(ABANDONED_JUDGMENT_MILLISECONDS - 1);
  await settle();
  expect(served).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  await serving;
});

it("refuses a start by anything but a resident", async () => {
  await expect(
    serveResidentJudgments(passes().judge, { on: process.on } as unknown as ResidentChannel),
  ).rejects.toThrow("Knowledge worker --judgments serves the resident that starts it");
});
