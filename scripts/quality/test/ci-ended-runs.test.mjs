import { expect, it } from "vitest";

import { listEndedRuns } from "../lib/ci-ended-runs.mjs";

const HOUR_MS = 3_600_000;
const repository = "owner/name";
const own = (id) => ({ id, head_repository: { full_name: repository } });

/** Answers each call for a page with what `runsOf` gives for the start of its day. */
function listing(runsOf) {
  const asked = [];
  const request = async (path) => {
    const query = new URL(path, "https://api.example.invalid").searchParams;
    asked.push(query.get("created"));
    const page = Number(query.get("page"));
    const size = Number(query.get("per_page"));
    return { workflow_runs: runsOf(asked.length).slice((page - 1) * size, page * size) };
  };
  return { asked, request };
}

it("lists the runs of each day once, newest first, without those of other repositories", async () => {
  const fork = { id: 9, head_repository: { full_name: "other/name" } };
  const days = { 1: [own(2), own(1), fork], 2: [own(3), own(2)] };
  const { asked, request } = listing((day) => days[day]);
  const runs = await listEndedRuns({ repository, since: 0, now: 30 * HOUR_MS, request });
  expect(runs.map(({ id }) => id)).toEqual([3, 2, 1]);
  expect(asked).toEqual([
    "1970-01-01T00:00:00.000Z..1970-01-02T00:00:00.000Z",
    "1970-01-02T00:00:00.000Z..1970-01-02T06:00:00.000Z",
  ]);
});

it("says so when a day has more runs than GitHub lists", async () => {
  const many = (count) => Array.from({ length: count }, (_, index) => own(index));
  const list = (count) =>
    listEndedRuns({
      repository,
      since: 0,
      now: HOUR_MS,
      request: listing(() => many(count)).request,
    });
  await expect(list(999)).resolves.toHaveLength(999);
  await expect(list(1_000)).rejects.toThrow("ci_ended_runs_too_many");
});
