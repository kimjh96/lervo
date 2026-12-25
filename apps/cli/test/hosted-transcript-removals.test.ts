import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  hostedTranscriptRemovalsPath,
  transcriptRemovalJournal,
  type HostedTranscriptRemoval,
} from "../src/hosted-transcript-removals.js";

let state: string;

beforeEach(async () => {
  state = await mkdtemp(resolve(tmpdir(), "lervo-transcript-removals-"));
});

afterEach(async () => {
  await rm(state, { recursive: true, force: true });
});

const removal: HostedTranscriptRemoval = {
  workspaceId: "wsp_a",
  agentId: "agt_a",
  provider: "claude",
  sessionId: "old",
  continuedBy: "new",
  reason: "continued_session_rested",
  bytes: 10,
};
const now = () => new Date("2026-12-25T00:00:00.000Z");
const lines = async (path: string) => (await readFile(path, "utf8")).trimEnd().split("\n");

describe("the journal of removed transcripts (ADR-0821)", () => {
  it("adds each step as one owner-only line beside the launch records", async () => {
    const path = hostedTranscriptRemovalsPath({ LERVO_USER_STATE_DIRECTORY: state });
    expect(path).toBe(resolve(state, "hosted-transcript-removals.jsonl"));
    const note = transcriptRemovalJournal(path, now);
    await note("started", removal);
    await note("removed", removal);
    expect((await lines(path)).map((line) => JSON.parse(line) as unknown)).toEqual([
      { at: "2026-12-25T00:00:00.000Z", step: "started", ...removal },
      { at: "2026-12-25T00:00:00.000Z", step: "removed", ...removal },
    ]);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("keeps a line that does not read, and lets the oldest lines leave past the bound", async () => {
    const path = resolve(state, "journal.jsonl");
    await writeFile(path, "{cut\n");
    const note = transcriptRemovalJournal(path, now);
    await note("started", removal);
    expect(await lines(path)).toHaveLength(2);
    expect((await lines(path))[0]).toBe("{cut");

    await writeFile(path, Array.from({ length: 600 }, (_, index) => `${index}\n`).join(""));
    await note("removed", removal);
    const kept = await lines(path);
    expect(kept).toHaveLength(512);
    expect(kept.at(-2)).toBe("599");
    expect(JSON.parse(kept.at(-1)!)).toMatchObject({ step: "removed", sessionId: "old" });
  });
});
