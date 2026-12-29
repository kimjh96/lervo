import { EventEmitter } from "node:events";

import { expect, it } from "vitest";

import {
  serveResidentProjections,
  type ProjectionAnswer,
  type ProjectionChannel,
} from "../src/resident-projection-worker.js";

function resident() {
  const events = new EventEmitter();
  const answers: ProjectionAnswer[] = [];
  const channel = Object.assign(events, {
    send: (answer: ProjectionAnswer) => {
      answers.push(answer);
      return true;
    },
  }) as unknown as ProjectionChannel;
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
    name: "TypeError",
    code: "ENOENT",
    message: "no file",
    stack: expect.stringContaining("resident-projection-worker.test"),
    errcode: null,
  });
  expect(refreshed.map(([root]) => root)).toEqual(["/a", "/b", "/d"]);
  ends.get("/d")!();
  await settle();
  expect(answers.map(({ id }) => id)).toEqual([1, 2, 3, 4]);
  expect(answers[2]).toEqual({ id: 3, skipped: true });
  events.emit("disconnect");
  await served;
});

it("refuses to run without the resident that starts it", async () => {
  await expect(
    serveResidentProjections(
      async () => undefined,
      new EventEmitter() as unknown as ProjectionChannel,
    ),
  ).rejects.toMatchObject({ message: expect.stringContaining("no resident did") });
});
