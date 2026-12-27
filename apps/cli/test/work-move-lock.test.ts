// A change that cannot get its turn to write changes nothing and says so (pli_37505f40).
import { isSqliteLockContention } from "@lervo/sqlite-connection";
import { expect, it, vi } from "vitest";

import { withPrivateFileLock } from "../src/private-file-lock.js";
import { withWorkMoveLock } from "../src/work-move-lock.js";
import { workMovesPath } from "../src/work-words-store.js";
import { caller, useSessionFixture } from "./agent-session-fixture.js";
import { reviewed } from "./work-own-words-fixture.js";

useSessionFixture();

/** A project whose lock no command of the test holds. */
const OTHER_PROJECT = "prj_sessionfixture2";

/** A wait shortened so that the test is not a real one. */
const locks = vi.hoisted(() => ({ waitMs: null as number | null }));
vi.mock("../src/private-file-lock.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/private-file-lock.js")>();
  const withPrivateFileLock: typeof actual.withPrivateFileLock = (path, update, options) => {
    const short = locks.waitMs === null ? options : { waitMs: locks.waitMs };
    return actual.withPrivateFileLock(path, update, short);
  };
  return { ...actual, withPrivateFileLock };
});

it("refuses with work_busy and changes nothing while another change is being written", async () => {
  const { at, review, ship } = await reviewed();
  const moves = await at.movesPath();
  const state = async () => ({
    records: [...(await at.ledger()).records.values()],
    words: await Promise.all([review, ship].map(at.words)),
  });
  const before = await state();
  const verdict = [
    "done",
    review,
    "--problem",
    "It drops a line.",
    "--message",
    "Ship without it.",
  ];
  const refused = await withPrivateFileLock(moves, async () => {
    locks.waitMs = 50;
    return at.run(at.orin, ...verdict);
  });
  locks.waitMs = null;
  expect(refused).toMatchObject({
    code: 1,
    error: {
      code: "work_busy",
      message: expect.stringContaining("Other changes of this project's work"),
    },
  });
  expect(await state()).toEqual(before);
  expect((await at.run(at.orin, ...verdict)).code).toBe(0);
}, 60_000);

it("passes on a wait that ran out inside the change, which may have changed something", async () => {
  const { at } = await reviewed();
  const held = `${workMovesPath(OTHER_PROJECT, caller(at.orin))}-inner`;
  locks.waitMs = 50;
  const inner = () => withPrivateFileLock(held, async () => undefined);
  const change = withPrivateFileLock(held, () =>
    withWorkMoveLock(OTHER_PROJECT, caller(at.orin), inner),
  ).finally(() => {
    locks.waitMs = null;
  });
  const error: unknown = await change.catch((thrown: unknown) => thrown);
  expect(isSqliteLockContention(error)).toBe(true);
}, 60_000);
