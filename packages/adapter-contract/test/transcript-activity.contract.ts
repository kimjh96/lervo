import { isAbsolute } from "node:path";

import { describe, expect, it } from "vitest";

import type { TranscriptActivityStrategy } from "../src/index.js";

/** The common suite every provider's transcript activity strategy passes. */
export function describeTranscriptActivityContract(strategy: TranscriptActivityStrategy): void {
  describe(`${strategy.provider} transcript activity contract`, () => {
    const transcript = "/home/owner/.provider/sessions/session-1.jsonl";

    it("derives absolute directories from the path alone, the same every time", () => {
      const directories = strategy.activityDirectories(transcript);
      expect(directories.every((directory) => isAbsolute(directory))).toBe(true);
      expect(strategy.activityDirectories(transcript)).toEqual(directories);
    });

    it("never names the transcript itself or a directory another session shares", () => {
      const directories = strategy.activityDirectories(transcript);
      const other = strategy.activityDirectories("/home/owner/.provider/sessions/session-2.jsonl");
      expect(directories).not.toContain(transcript);
      expect(directories.filter((directory) => other.includes(directory))).toEqual([]);
    });
  });
}
