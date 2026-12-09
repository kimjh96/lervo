import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  KeptNotices,
  NOTICES_KEPT,
  type KeptNotice,
  type NoticeKeeping,
} from "../src/work-notices-kept.js";
import { WorkNotices } from "../src/work-notices.js";

let root: string;
let path: string;
let reported: string[];

beforeEach(async () => {
  root = await mkdtemp(resolve(tmpdir(), "lervo-kept-notices-"));
  path = resolve(root, "work-notices.json");
  reported = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

/** A store over the test's file whose every change can be waited for. */
function keeping(): NoticeKeeping & { settled(): Promise<void> } {
  const store = new KeptNotices(path, (message) => reported.push(message));
  const pending: Promise<unknown>[] = [];
  const tracked =
    <A extends unknown[], R>(run: (...arguments_: A) => Promise<R>) =>
    (...arguments_: A): Promise<R> => {
      const done = run(...arguments_);
      pending.push(done);
      return done;
    };
  return {
    left: tracked(() => store.left()),
    keep: tracked((lines: readonly KeptNotice[]) => store.keep(lines)),
    struck: tracked((ids: readonly string[]) => store.struck(ids)),
    settled: async () => {
      while (pending.length > 0) await Promise.all(pending.splice(0));
    },
  };
}

/** A core's lines, and what its link wrote while it was open. */
async function core(open = true) {
  const kept = keeping();
  const made = new WorkNotices(() => 7, kept);
  const written: { sessionId: string; code: string; createdAtMs: number }[] = [];
  const write = (line: string) => {
    if (!open) return false;
    written.push(...(JSON.parse(line) as { notices: typeof written }).notices);
    return true;
  };
  await kept.settled();
  return { made, kept, written, write };
}

const onDisk = async () =>
  (JSON.parse(await readFile(path, "utf8")) as { notices: KeptNotice[] }).notices;

describe("lines that say something was not saved outlive their core (pli_baf3597a)", () => {
  it("a turn's end that was not recorded reaches the next core's app, once", async () => {
    // No app watched this core, and it exited.
    const first = await core();
    first.made.add("ses_quiet", "work_turn_unrecorded", undefined);
    await first.kept.settled();
    expect(await onDisk()).toMatchObject([
      { sessionId: "ses_quiet", code: "work_turn_unrecorded" },
    ]);

    const next = await core();
    await next.made.sendWith(next.write);
    await next.kept.settled();
    expect(next.written).toEqual([
      { sessionId: "ses_quiet", code: "work_turn_unrecorded", parameters: {}, createdAtMs: 7 },
    ]);
    // The session host has it now, so it is struck: a third core shows nothing again.
    expect(await onDisk()).toEqual([]);
    const third = await core();
    await third.made.sendWith(third.write);
    expect(third.written).toEqual([]);
  });

  it("is shown once though the app watches before the core read its file", async () => {
    const first = await core();
    first.made.add("ses_quiet", "work_turn_unrecorded", undefined);
    await first.kept.settled();
    const kept = keeping();
    const written: unknown[] = [];
    const made = new WorkNotices(() => 7, kept);
    // The watch comes while the start's read still runs; both reads give the line.
    await made.sendWith((line) => written.push(JSON.parse(line)) > 0);
    await kept.settled();
    expect(written).toHaveLength(1);
    expect(await onDisk()).toEqual([]);
  });

  it("a line said once the link closed waits for the next core", async () => {
    const draining = await core(false);
    await draining.made.sendWith(draining.write);
    draining.made.add("ses_a", "work_turn_unrecorded", undefined);
    draining.made.add("ses_a", "work_mentions", { turn: "true" });
    await draining.kept.settled();
    expect(draining.written).toEqual([]);
    // Only what says something was lost is kept.
    expect((await onDisk()).map(({ code }) => code)).toEqual(["work_turn_unrecorded"]);

    const next = await core();
    await next.made.sendWith(next.write);
    await next.kept.settled();
    expect(next.written.map(({ code }) => code)).toEqual(["work_turn_unrecorded"]);
    expect(await onDisk()).toEqual([]);
  });

  it("an older app that reads lines only with answers gets them with the session's next answer", async () => {
    const first = await core();
    first.made.add("ses_old", "work_stop_unsaved", undefined);
    await first.kept.settled();
    const next = await core();
    expect(next.made.lines("ses_other")).toEqual([]);
    expect(next.made.lines("ses_old")).toMatchObject([
      { kind: "item", content: { kind: "lervo_notice", code: "work_stop_unsaved" } },
    ]);
    await next.kept.settled();
    expect(await onDisk()).toEqual([]);
  });

  it("writes nothing to disk for a line the app took at once", async () => {
    const live = await core();
    await live.made.sendWith(live.write);
    live.made.add("ses_a", "work_turn_unrecorded", undefined);
    await live.kept.settled();
    expect(live.written).toHaveLength(1);
    expect(await readdir(root)).toEqual([]);
  });
});

describe("the file of kept lines", () => {
  const line = (n: number): KeptNotice => ({
    id: `ntc_${n}`,
    sessionId: "ses_a",
    code: "work_turn_unrecorded",
    parameters: {},
    createdAtMs: n,
  });

  it("keeps the newest lines past its bound and says how many went", async () => {
    const store = new KeptNotices(path, (message) => reported.push(message));
    await store.keep(Array.from({ length: NOTICES_KEPT + 2 }, (_, n) => line(n)));
    const left = await store.left();
    expect(left).toHaveLength(NOTICES_KEPT);
    expect(left[0]!.id).toBe("ntc_2");
    expect(reported).toEqual(["work_notices_full dropped=2"]);
  });

  it("reads only lines it keeps, and sets aside bytes that are no file of lines", async () => {
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        notices: [line(1), { ...line(2), code: "work_next" }, { ...line(3), createdAtMs: "x" }],
      }),
    );
    const store = new KeptNotices(path, (message) => reported.push(message));
    expect((await store.left()).map(({ id }) => id)).toEqual(["ntc_1"]);

    await writeFile(path, "not json");
    expect(await store.left()).toEqual([]);
    expect(reported).toEqual(["work_notices_unreadable"]);
    expect(
      (await readdir(root)).some((name) => name.startsWith("work-notices.json.unreadable.")),
    ).toBe(true);
    // What comes from now on is kept in a new file.
    await store.keep([line(4)]);
    expect((await store.left()).map(({ id }) => id)).toEqual(["ntc_4"]);
  });
});
