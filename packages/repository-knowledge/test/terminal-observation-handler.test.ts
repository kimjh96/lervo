import { describe, expect, it } from "vitest";

import {
  mergeObservationHandler,
  observationEventsMissing,
} from "../src/terminal-observation-handler.js";

const command = "lervo terminal hook --provider claude --contract 2 --observe";
const group = (matcher: string) => ({
  matcher,
  hooks: [{ type: "command", command, timeout: 15 }],
});
/** Settings Lervo wrote before the matcher took GitHub tools. */
const OLD = JSON.stringify({
  hooks: {
    PreToolUse: [group("Bash")],
    PostToolUse: [group("Bash")],
    PostToolUseFailure: [group("Bash")],
  },
});

describe("the observation handler in a repository's settings", () => {
  it("counts a handler written with an older matcher as present", () => {
    expect(observationEventsMissing([OLD])).toEqual([]);
    expect(observationEventsMissing([])).toEqual([
      "PreToolUse",
      "PostToolUse",
      "PostToolUseFailure",
    ]);
  });

  it("replaces an older matcher, leaving one group at each event", () => {
    const merged = mergeObservationHandler(OLD, "claude", command);
    if ("blocker" in merged) throw new Error(merged.blocker);
    const hooks = (JSON.parse(merged.content) as { hooks: Record<string, unknown> }).hooks;
    for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"])
      expect(hooks[event]).toEqual([group("Bash|.*[Gg]it[Hh]ub.*")]);
  });
});
