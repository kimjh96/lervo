import { expect, it } from "vitest";

import { coalescedRefresh } from "../src/resident-projection-refresh.js";

it("reports a failed refresh, but not one that the resident's own stop ended", async () => {
  const resident = new AbortController();
  const failures: unknown[] = [];
  let fail!: (error: Error) => void;
  const { refresh, running } = coalescedRefresh(
    () => new Promise((_resolve, reject) => (fail = reject)),
    { movedAt: () => new Date() },
    resident.signal,
    (error, subject) => failures.push([(error as Error).message, subject]),
  );
  const failed = refresh();
  fail(new Error("no snapshot"));
  expect(await failed).toBe(false);
  expect(failures).toEqual([["no snapshot", "health_refresh"]]);

  const stopped = refresh();
  resident.abort();
  fail(new Error("stopped"));
  expect(await stopped).toBe(false);
  expect(running()).toBeNull();
  expect(failures).toHaveLength(1);
});
