import { expect, it } from "vitest";

import { describeTranscriptActivityContract } from "../../adapter-contract/test/transcript-activity.contract.js";
import { claudeTranscriptActivityStrategy as strategy } from "../src/transcript-activity.js";

describeTranscriptActivityContract(strategy);

it("names the session's subagent directory beside its transcript", () => {
  expect(strategy.activityDirectories("/Users/owner/.claude/projects/-repo/3b1f.jsonl")).toEqual([
    "/Users/owner/.claude/projects/-repo/3b1f/subagents",
  ]);
});

it("names nothing for a path that is not a session transcript", () => {
  expect(strategy.activityDirectories("/Users/owner/.claude/projects/-repo/notes.txt")).toEqual([]);
});
