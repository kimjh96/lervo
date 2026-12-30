import { execFile, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

import { residentCycleFailure } from "@lervo/repository-knowledge-runtime";
import { expect, it } from "vitest";

import { residentProjectionProcess } from "../src/resident-projection-process.js";
import {
  serveResidentProjections,
  type ProjectionAnswer,
} from "../src/resident-projection-worker.js";
import type { ResidentChannel } from "../src/resident-process.js";

function resident() {
  const events = new EventEmitter();
  const answers: ProjectionAnswer[] = [];
  const channel = Object.assign(events, {
    send: (answer: ProjectionAnswer) => {
      answers.push(answer);
      return true;
    },
  }) as unknown as ResidentChannel;
  const ask = (id: number, root: string) =>
    events.emit("message", { id, root, movedAt: "2026-12-29T00:00:00.000Z" });
  return { events, answers, channel, ask };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

it("runs one refresh at a time, in order, and answers each when it ended", async () => {
  const { events, answers, channel, ask } = resident();
  const ends = new Map<string, (failure?: unknown) => void>();
  const refreshed: [string, string][] = [];
  const served = serveResidentProjections((root, movedAt) => {
    refreshed.push([root, movedAt.toISOString()]);
    return new Promise((resolve, reject) =>
      ends.set(root, (failure) => (failure === undefined ? resolve() : reject(failure))),
    );
  }, channel);
  ask(1, "/a");
  ask(2, "/b");
  ask(3, "/c");
  ask(4, "/d");
  events.emit("message", { id: 3, abandoned: true });
  await settle();
  expect(refreshed).toEqual([["/a", "2026-12-29T00:00:00.000Z"]]);
  ends.get("/a")!();
  await settle();
  expect(answers).toEqual([{ id: 1, ok: true }]);
  ends.get("/b")!(Object.assign(new TypeError("no file"), { code: "ENOENT" }));
  await settle();
  // The abandoned one is answered without a run, and the failed one stops nothing after it.
  expect(answers[1]).toEqual({
    id: 2,
    ok: false,
    failure: {
      name: "TypeError",
      code: "ENOENT",
      message: "no file",
      stack: expect.stringContaining("resident-projection-worker.test"),
      errcode: null,
      signal: null,
      cause: null,
    },
  });
  expect(refreshed.map(([root]) => root)).toEqual(["/a", "/b", "/d"]);
  ends.get("/d")!();
  await settle();
  expect(answers.map(({ id }) => id)).toEqual([1, 2, 3, 4]);
  expect(answers[2]).toEqual({ id: 3, skipped: true });
  events.emit("disconnect");
  await served;
});

it("loses nothing of a failure that the resident's log line names", async () => {
  const stopped = await new Promise<unknown>((resolve) =>
    execFile("sleep", ["5"], { timeout: 20 }, (error) => resolve(error)),
  );
  function failedCall() {
    return new TypeError("fetch failed", {
      cause: Object.assign(new Error("no answer"), { code: "ETIMEDOUT", cause: new Error("deep") }),
    });
  }
  for (const [error, detail] of [
    [stopped, "Error SIGTERM"],
    [failedCall(), "TypeError in failedCall, caused by Error ETIMEDOUT in failedCall"],
    ["text", null],
  ] as const) {
    expect(residentCycleFailure(error, "/r").detail).toBe(detail);
    // The two ends of the channel, joined as a process's channel joins them: by JSON alone.
    const resident = new EventEmitter();
    const refresher = Object.assign(new EventEmitter(), {
      send: (message: unknown) =>
        queueMicrotask(() => resident.emit("message", JSON.parse(JSON.stringify(message)))),
    });
    const child = Object.assign(resident, {
      pid: 1,
      connected: true,
      send: (message: unknown) => queueMicrotask(() => refresher.emit("message", message)),
    });
    void serveResidentProjections(
      () => Promise.reject(error),
      refresher as unknown as ResidentChannel,
    );
    const { refresh } = residentProjectionProcess(
      () => undefined,
      () => child as unknown as ChildProcess,
    );
    const crossed: unknown = await refresh("/r", new Date(), new AbortController().signal).catch(
      (failure: unknown) => failure,
    );
    // A thrown value that is no error arrives as one without a place.
    expect(residentCycleFailure(crossed, "/r").detail).toBe(detail ?? "Error");
  }
});

it("refuses to run without the resident that starts it", async () => {
  await expect(
    serveResidentProjections(
      async () => undefined,
      new EventEmitter() as unknown as ResidentChannel,
    ),
  ).rejects.toMatchObject({ message: expect.stringContaining("no resident did") });
});
