// ADR-0919: how long the text a start left out stays on disk.
import { mkdtemp, readFile, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { keepOmittedStart, omittedStartPath } from "../src/session-start-omitted.js";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-24T00:00:00.000Z");
const omitted = [{ kind: "guide", name: "the guide", text: "Guide." }] as const;
let evidenceRoot = "";
beforeEach(async () => {
  evidenceRoot = await mkdtemp(join(tmpdir(), "lervo-start-omitted-"));
});
afterEach(() => rm(evidenceRoot, { recursive: true, force: true }));

const session = (providerSessionId: string) => ({
  evidenceRoot,
  provider: "claude",
  providerSessionId,
});
const gone = { code: "ENOENT" };

it("removes the session's own file at a start that leaves nothing out, and no other session's", async () => {
  await keepOmittedStart(session("one"), omitted, now);
  await keepOmittedStart(session("two"), omitted, now);
  await keepOmittedStart(session("one"), [], now);
  await expect(stat(omittedStartPath(session("one")))).rejects.toMatchObject(gone);
  expect(await readFile(omittedStartPath(session("two")), "utf8")).toBe("## the guide\n\nGuide.\n");
});

it("removes files older than 30 days at a start that writes one, and keeps younger ones", async () => {
  for (const [id, days] of [
    ["old", 31],
    ["young", 29],
  ] as const) {
    await keepOmittedStart(session(id), omitted, now);
    const at = new Date(now.getTime() - days * DAY);
    await utimes(omittedStartPath(session(id)), at, at);
  }
  await keepOmittedStart(session("one"), omitted, now);
  await expect(stat(omittedStartPath(session("old")))).rejects.toMatchObject(gone);
  await stat(omittedStartPath(session("young")));
});
