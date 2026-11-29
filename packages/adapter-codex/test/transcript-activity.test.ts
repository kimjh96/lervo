import { expect, it } from "vitest";

import { describeTranscriptActivityContract } from "../../adapter-contract/test/transcript-activity.contract.js";
import { codexTranscriptActivityStrategy as strategy } from "../src/transcript-activity.js";

describeTranscriptActivityContract(strategy);

it("names no directory beside a rollout file", () => {
  expect(strategy.activityDirectories("/Users/owner/.codex/sessions/rollout-1.jsonl")).toEqual([]);
});
