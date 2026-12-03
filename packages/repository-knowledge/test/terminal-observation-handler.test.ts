import { describe, expect, it } from "vitest";

import { terminalHookCommand } from "../src/index.js";
import { removeObservationHandler } from "../src/terminal-observation-handler.js";

const command = `${terminalHookCommand("claude")} --observe`;
const ours = { type: "command", command, timeout: 15 };
const users = { type: "command", command: "my-own-check" };
const knowledge = { type: "command", command: `${terminalHookCommand("claude")} --knowledge` };
const group = (...hooks: object[]) => ({ matcher: "Bash", hooks });
const remove = (settings: string) => removeObservationHandler(settings, command);

/** The hooks left, the same whether the file was written with spaces or without. */
function hooksOf(settings: unknown): unknown {
  const [tight, spaced] = [0, 2].map(
    (indent) => JSON.parse(remove(JSON.stringify(settings, null, indent)).content) as unknown,
  );
  expect(tight).toEqual(spaced);
  return (spaced as { hooks: unknown }).hooks;
}

describe("the retired observation handler in a repository's settings (ADR-0700)", () => {
  it.each([0, 1, 2])("removes Lervo's group at place %i, and keeps the others", (place) => {
    const others = [group(users), { matcher: "Read", hooks: [knowledge] }];
    const PostToolUse = others.toSpliced(place, 0, group(ours));
    expect(hooksOf({ hooks: { PostToolUse }, other: 1 })).toEqual({ PostToolUse: others });
  });

  it("removes several groups, and an event left empty", () => {
    expect(
      hooksOf({
        hooks: {
          PreToolUse: [{ matcher: "Read", hooks: [knowledge] }, group(ours)],
          PostToolUse: [group(ours)],
          PostToolUseFailure: [group(ours), group(ours)],
        },
      }),
    ).toEqual({ PreToolUse: [{ matcher: "Read", hooks: [knowledge] }] });
  });

  it.each([
    ["first", [ours, users], [users]],
    ["last", [users, ours], [users]],
    ["between", [users, ours, knowledge], [users, knowledge]],
  ])("keeps the user's handlers beside Lervo's, %s in the group", (_where, hooks, left) => {
    expect(hooksOf({ hooks: { PostToolUse: [group(...hooks)] } })).toEqual({
      PostToolUse: [group(...left)],
    });
  });

  it("keeps every comment, byte for byte", () => {
    const settings = `{
  // before
  "hooks": {
    "PostToolUse": [
      // mine
      { "matcher": "Edit", "hooks": [{ "type": "command", "command": "my-own-check" }] }, // end
      /* above ours */
      ${JSON.stringify(group(ours))}
      // below ours
    ],
    "PreToolUse": [
      {
        "matcher": "Bash", // my matcher
        "hooks": [
          // my handler
          { "type": "command", "command": "my-own-check" }, /* tail */
          ${JSON.stringify(ours)} // after
        ]
      }
    ]
  } // last
}
`;
    const { content, left } = remove(settings);
    expect(left).toEqual([]);
    expect(content).not.toContain("--observe");
    const comments = (text: string) => text.match(/\/\/ [a-z ]+|\/\* [a-z ]+ \*\//gu);
    expect(comments(content)).toEqual(comments(settings));
    // Only Lervo's handlers, the commas before them, and blank lines are gone.
    const bare = (text: string) => text.replace(/\s+/gu, "");
    expect(bare(content)).toBe(
      bare(settings)
        .replace(`}]},//end`, `}]}//end`)
        .replace(`,/*tail*/`, `/*tail*/`)
        .replace(bare(JSON.stringify(group(ours))), "")
        .replace(bare(JSON.stringify(ours)), ""),
    );
  });

  it.each([
    ["the user's command on the same line", `my-own-check && ${command}`],
    ["the user's command after it", `${command} && my-own-check`],
    [
      "an unrelated program with the same options",
      "other --provider claude --contract 2 --observe",
    ],
    ["a command of another place", command.replace("runtime-v2.mjs", "mine.mjs")],
  ])("leaves and reports %s", (_what, other) => {
    const settings = JSON.stringify({
      hooks: { PostToolUse: [group({ type: "command", command: other })] },
    });
    const { content, left } = remove(settings);
    expect(content).toBe(settings);
    expect(left).toEqual(["PostToolUse"]);
  });

  it("leaves and reports a handler that holds a comment of the user's", () => {
    const settings = `{ "hooks": { "PostToolUse": [{ "matcher": "Bash", "hooks": [
      { "type": "command", /* why */ "command": ${JSON.stringify(command)}, "timeout": 15 }
    ] }] } }`;
    expect(remove(settings)).toEqual({ content: settings, left: ["PostToolUse"] });
  });

  it.each([
    ["cut short after the handler", (text: string) => text.slice(0, -1)],
    ["cut short inside another event", (text: string) => text.slice(0, text.indexOf("keep") + 2)],
    ["followed by other text", (text: string) => `${text}}`],
  ])("leaves settings %s unchanged, byte for byte", (_what, broken) => {
    const whole = JSON.stringify({
      hooks: { PostToolUse: [group({ type: "command", command })], Stop: [], other: "keep" },
    });
    const settings = broken(whole);
    expect(settings).not.toBe(whole);
    expect(remove(settings)).toEqual({ content: settings, left: [] });
  });

  it("leaves settings without the handler unchanged, byte for byte", () => {
    const settings = '{\n  // mine\n  "hooks": { "PostToolUse": [] },\n}\n';
    expect(remove(settings)).toEqual({ content: settings, left: [] });
  });
});
