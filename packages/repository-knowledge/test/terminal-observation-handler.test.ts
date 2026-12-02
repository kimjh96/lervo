import { describe, expect, it } from "vitest";

import { removeObservationHandler } from "../src/terminal-observation-handler.js";

const ours = {
  type: "command",
  command: "lervo terminal hook --provider claude --contract 2 --observe",
  timeout: 15,
};
const users = { type: "command", command: "my-own-check" };
const knowledge = {
  type: "command",
  command: "lervo terminal hook --provider claude --contract 2 --knowledge",
};
/** The hooks left, the same whether the file was written with spaces or without. */
function hooksOf(settings: unknown): unknown {
  const [tight, spaced] = [0, 2].map(
    (indent) =>
      JSON.parse(removeObservationHandler(JSON.stringify(settings, null, indent))) as {
        hooks: unknown;
      },
  );
  expect(tight).toEqual(spaced);
  return spaced?.hooks;
}

describe("the retired observation handler in a repository's settings (ADR-0699)", () => {
  it("removes Lervo's groups, whatever their matcher, and an event left empty", () => {
    const group = (matcher: string) => ({ matcher, hooks: [ours] });
    expect(
      hooksOf({
        hooks: {
          PreToolUse: [{ matcher: "Read", hooks: [knowledge] }, group("Bash")],
          PostToolUse: [group("Bash|.*[Gg]it[Hh]ub.*")],
          PostToolUseFailure: [group("Bash"), group("Bash|.*[Gg]it[Hh]ub.*")],
        },
      }),
    ).toEqual({ PreToolUse: [{ matcher: "Read", hooks: [knowledge] }] });
  });

  it("keeps the user's handlers, alone or beside Lervo's", () => {
    expect(
      hooksOf({
        hooks: {
          PostToolUse: [
            { matcher: "Bash", hooks: [users, ours] },
            { matcher: "Edit", hooks: [users] },
          ],
        },
      }),
    ).toEqual({
      PostToolUse: [
        { matcher: "Bash", hooks: [users] },
        { matcher: "Edit", hooks: [users] },
      ],
    });
  });

  it("keeps the comments around the user's groups", () => {
    const mine =
      '{ "matcher": "Edit", "hooks": [{ "type": "command", "command": "my-own-check" }] }';
    const settings = `{\n  "hooks": {\n    "PostToolUse": [\n      // mine\n      ${mine},\n      ${JSON.stringify({ matcher: "Bash", hooks: [ours] })}\n    ]\n  }\n}\n`;
    const left = removeObservationHandler(settings);
    expect(left).toContain("// mine");
    expect(left).not.toContain("--observe");
  });

  it("leaves settings without the handler unchanged, byte for byte", () => {
    const settings = '{\n  // mine\n  "hooks": { "PostToolUse": [] }\n}\n';
    expect(removeObservationHandler(settings)).toBe(settings);
  });
});
