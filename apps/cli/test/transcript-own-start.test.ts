import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createdTranscriptStart, transcriptOwnStart } from "../src/transcript-own-start.js";

describe("where a session's own lines start in its transcript (ADR-1168)", () => {
  let root: string;
  let path: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "lervo-own-start-"));
    path = join(root, "session.jsonl");
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const lines = (...values: object[]) =>
    values.map((value) => `${JSON.stringify(value)}\n`).join("");
  const copied = lines(
    { type: "derived-from", sessions: [{ id: "earlier", via: "fork" }] },
    { type: "queue-operation", timestamp: "2026-12-31T05:18:29.156Z" },
    { type: "user", uuid: "a", timestamp: "2026-12-31T05:17:39.419Z" },
  );

  it("is after the lines copied from the earlier session, and 0 for every other transcript", async () => {
    await writeFile(
      path,
      copied + lines({ type: "user", uuid: "b", timestamp: "2026-12-31T06:00:00Z" }),
    );
    expect(await transcriptOwnStart("claude", path)).toBe(Buffer.byteLength(copied));
    // Codex copies nothing into another session's record.
    expect(await transcriptOwnStart("codex", path)).toBe(0);
    await writeFile(path, lines({ type: "user", uuid: "b" }));
    expect(await transcriptOwnStart("claude", path)).toBe(0);
  });

  it("is unknown, with the read's code said, when the transcript cannot be read", async () => {
    const said: string[] = [];
    expect(await transcriptOwnStart("claude", path, (line) => said.push(line))).toBeNull();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(
      /^transcript_own_start_unreadable \(ENOENT\): Lervo could not read where .+\n$/u,
    );
  });

  it("is read for a turn whose transcript its prompt did not find, and for no other", async () => {
    await writeFile(path, copied);
    const position = {
      path,
      offset: 0,
      device: "1",
      inode: "1",
      prefixBytes: 0,
      prefixDigest: `sha256:${"0".repeat(64)}`,
    };
    const started = (marker: Parameters<typeof createdTranscriptStart>[1]) =>
      createdTranscriptStart("claude", marker, path);
    expect(await started({ transcript: null, transcriptAbsent: path })).toBe(
      Buffer.byteLength(copied),
    );
    expect(await started({ transcript: position })).toBeNull();
    expect(
      await started({ transcript: null, transcriptAbsent: path, judgeFrom: position }),
    ).toBeNull();
    expect(await started(null)).toBeNull();
  });
});
