// A message written while a turn runs joins it or begins the next one. Between the end of the one and
// the first sign of the other, prompt hooks run for seconds, and a session that looks at rest then may
// be started again, without the message (ADR-1076). The lines are as Claude Code 2.1.358 wrote them.
import { describe, expect, it } from "vitest";

import { ClaudeHostedStreamDecoder } from "../src/index.js";

const init = { type: "system", subtype: "init", cwd: "/work" };
const replay = (text: string, fields: object = {}) => ({
  type: "user",
  message: { role: "user", content: [{ type: "text", text }] },
  isReplay: true,
  ...fields,
});
const result = (fields: object = {}) => ({ type: "result", subtype: "success", ...fields });

/** A turn that runs, begun with a message Claude Code has read. */
function running() {
  const decoder = new ClaudeHostedStreamDecoder(() => 5);
  const statuses = (...lines: object[]) =>
    decoder
      .output(new TextEncoder().encode(lines.map((line) => `${JSON.stringify(line)}\n`).join("")))
      .flatMap((event) => (event.kind === "status" ? [event.event] : []));
  decoder.send("Go");
  expect(statuses(init, replay("Go"))).toEqual([]);
  return { decoder, statuses };
}

describe("a message written into a running Claude Code turn", () => {
  it.each([
    ["finished", {}],
    ["was paused by a hook", { terminal_reason: "hook_stopped" }],
    ["was stopped by the owner", { terminal_reason: "aborted_tools" }],
  ])("begins the next turn at once when the one that %s left it unread", (_name, fields) => {
    const { decoder, statuses } = running();
    decoder.send("One more thing");
    expect(statuses(result(fields))).toEqual(["turn_finished", "turn_started"]);
    // The prompt hooks ran, and Claude Code says the turn began: it is the same one.
    expect(statuses(init, replay("One more thing"))).toEqual([]);
    expect(statuses(result())).toEqual(["turn_finished"]);
  });

  it("leaves the session at rest once the turn has read it", () => {
    const { decoder, statuses } = running();
    decoder.send("One");
    decoder.send("Two");
    decoder.sendWithImages("What colour?", [{ mediaType: "image/png", data: "AA==" }]);
    statuses(replay("One"), replay("Two"), replay("What colour?"));
    expect(statuses(result())).toEqual(["turn_finished"]);
  });

  it("begins one turn with several messages, which are repeated as one", () => {
    const { decoder, statuses } = running();
    decoder.send("One");
    decoder.send("Two");
    expect(statuses(result())).toEqual(["turn_finished", "turn_started"]);
    expect(statuses(init, replay("One\nTwo"), result())).toEqual(["turn_finished"]);
  });

  it("takes a command as read by the turn it began, which repeats it as something else", () => {
    const { decoder, statuses } = running();
    decoder.send("/compact");
    expect(statuses(result())).toEqual(["turn_finished", "turn_started"]);
    const said = replay("<local-command-stdout>Compacted </local-command-stdout>");
    expect(statuses(init, said, result())).toEqual(["turn_finished"]);
  });

  it("keeps one written before Claude Code said that the turn began", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 5);
    const lines = (...of: object[]) =>
      new TextEncoder().encode(of.map((line) => `${JSON.stringify(line)}\n`).join(""));
    decoder.send("Go");
    decoder.send("One more thing");
    decoder.output(lines(init, replay("Go")));
    expect(decoder.output(lines(result()))).toContainEqual({
      kind: "status",
      event: "turn_started",
    });
  });

  it("begins nothing after the owner stopped a turn whose prompt hooks still ran", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 5);
    decoder.send("Go");
    decoder.interrupt();
    const ended = `${JSON.stringify(result({ terminal_reason: "aborted_streaming" }))}\n`;
    expect(decoder.output(new TextEncoder().encode(ended))).not.toContainEqual({
      kind: "status",
      event: "turn_started",
    });
  });

  it("keeps the second of two messages with the same words", () => {
    const { decoder, statuses } = running();
    decoder.send("Go on");
    decoder.send("Go on");
    expect(statuses(replay("Go on"), result())).toEqual(["turn_finished", "turn_started"]);
  });
});

it("tells a turn Claude Code begins by itself as it begins", () => {
  const { statuses } = running();
  expect(statuses(result())).toEqual(["turn_finished"]);
  expect(statuses(init)).toEqual(["turn_started"]);
  expect(statuses(result())).toEqual(["turn_finished"]);
});
