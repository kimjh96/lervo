// When a Claude Code turn is over. A message written while a turn runs joins it or begins the next
// one; prompt hooks run between the two for seconds, and a session that looks at rest then may be
// started again, without the message (ADR-1076). The lines are as Claude Code 2.1.358 wrote them with
// CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS, in the order it wrote them.
import { describe, expect, it } from "vitest";

import { ClaudeHostedStreamDecoder } from "../src/index.js";
import { CLAUDE_HOSTED_ENVIRONMENT } from "../src/hosted-session.js";

const state = (value: string) => ({
  type: "system",
  subtype: "session_state_changed",
  state: value,
});
const [works, rests] = [state("running"), state("idle")];
const init = { type: "system", subtype: "init", cwd: "/work" };
const replay = (text: string) => ({
  type: "user",
  message: { role: "user", content: [{ type: "text", text }] },
  isReplay: true,
});
const result = (fields: object = {}) => ({ type: "result", subtype: "success", ...fields });
const background = { type: "system", subtype: "background_tasks_changed", tasks: [] };

function opened() {
  const decoder = new ClaudeHostedStreamDecoder(() => 5);
  const events = (...lines: object[]) =>
    decoder.output(
      new TextEncoder().encode(lines.map((line) => `${JSON.stringify(line)}\n`).join("")),
    );
  const statuses = (...lines: object[]) =>
    events(...lines).flatMap((event) => (event.kind === "status" ? [event.event] : []));
  return { decoder, events, statuses };
}

/** A turn that runs, begun with a message Claude Code has read. */
function running() {
  const made = opened();
  made.decoder.send("Go");
  expect(made.statuses(works, init, replay("Go"))).toEqual([]);
  return made;
}

it("asks Claude Code to say its state", () => {
  expect(CLAUDE_HOSTED_ENVIRONMENT.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS).toBe("1");
});

describe("the end of a Claude Code turn that says its state", () => {
  it("is told with its result once Claude Code rests", () => {
    const { decoder, statuses } = running();
    expect(statuses(result())).toEqual([]);
    expect(decoder.takeTurnEnds()).toEqual([]);
    expect(statuses(rests)).toEqual(["turn_finished"]);
    expect(decoder.takeTurnEnds()).toEqual([{ kind: "normal" }]);
    expect(statuses(rests)).toEqual([]);
  });

  it.each([
    ["finished", {}, "normal"],
    ["was paused by a hook", { terminal_reason: "hook_stopped" }, "hook_stopped"],
    ["was stopped by the owner", { terminal_reason: "aborted_tools" }, "stopped"],
  ])("waits for the turn of a message that the one that %s left unread", (_name, fields, kind) => {
    const { decoder, statuses } = running();
    decoder.send("One more thing");
    // The prompt hooks run now, and the session is at work.
    expect(statuses(result(fields), background)).toEqual([]);
    expect(statuses(init, replay("One more thing"))).toEqual(["turn_finished", "turn_started"]);
    expect(decoder.takeTurnEnds()).toEqual([{ kind }]);
    expect(statuses(result(), rests)).toEqual(["turn_finished"]);
    expect(decoder.takeTurnEnds()).toEqual([{ kind: "normal" }]);
  });

  it("comes although a prompt hook refused the message, which Claude Code never repeats", () => {
    const { decoder, statuses } = running();
    decoder.send("Refused");
    expect(statuses(result(), rests)).toEqual(["turn_finished"]);
    expect(statuses(works, init, result(), rests)).toEqual(["turn_started", "turn_finished"]);
  });

  it("comes although Claude Code repeats the message in other words", () => {
    const { decoder, statuses } = running();
    decoder.send("  Trim me \n\n");
    expect(statuses(replay("Trim me"), result(), rests)).toEqual(["turn_finished"]);
  });

  it("shows the owner's stop at once, before the next turn begins", () => {
    const { decoder, events } = running();
    decoder.send("One more thing");
    decoder.interrupt();
    expect(events(result({ terminal_reason: "aborted_tools" }))).toMatchObject([
      { kind: "item", content: { code: "turn_stopped" } },
    ]);
  });

  it("is of the result that comes after the word that Claude Code rests", () => {
    const { decoder, statuses } = running();
    expect(statuses(rests)).toEqual([]);
    expect(statuses(result({ terminal_reason: "hook_stopped" }))).toEqual(["turn_finished"]);
    expect(decoder.takeTurnEnds()).toEqual([{ kind: "hook_stopped" }]);
  });

  it("comes without a result when Claude Code took work up and wrote nothing", () => {
    const { decoder, statuses } = opened();
    decoder.send("Go");
    expect(statuses(works, rests)).toEqual(["turn_finished"]);
    expect(decoder.takeTurnEnds()).toEqual([{ kind: "normal" }]);
  });

  it("comes without a result when it wrote nothing after a turn that did", () => {
    const { decoder, statuses } = running();
    expect(statuses(result(), rests)).toEqual(["turn_finished"]);
    decoder.send("Refused");
    expect(statuses(works, rests)).toEqual(["turn_finished"]);
  });

  it("keeps no stop that was asked for while it waited", () => {
    const { decoder, statuses } = running();
    expect(statuses(result())).toEqual([]);
    decoder.interrupt();
    expect(statuses(rests)).toEqual(["turn_finished"]);
    decoder.send("Refused");
    expect(statuses(works, rests)).toEqual(["turn_finished"]);
    expect(decoder.takeTurnEnds()).toEqual([{ kind: "normal" }, { kind: "normal" }]);
  });

  it("leaves a stop that was asked for while it waited to the turn that follows", () => {
    const { decoder, statuses } = running();
    decoder.send("One more thing");
    statuses(result());
    decoder.interrupt();
    expect(statuses(init, result({ is_error: true }), rests)).toEqual([
      "turn_finished",
      "turn_started",
      "turn_finished",
    ]);
    expect(decoder.takeTurnEnds()).toEqual([{ kind: "normal" }, { kind: "stopped" }]);
  });

  it("is not taken from a word of rest said before the message", () => {
    const { decoder, statuses } = running();
    statuses(result(), rests);
    decoder.send("Next");
    expect(statuses(rests)).toEqual([]);
    expect(statuses(works, init, replay("Next"), result(), rests)).toEqual(["turn_finished"]);
  });

  it("counts what it took up before each end", () => {
    const { decoder, statuses } = running();
    decoder.takeUptakes();
    decoder.send("One more thing");
    statuses(result());
    // The end that waits is not counted before it is told.
    expect(decoder.takeUptakes()).toEqual([]);
    statuses(init, replay("One more thing"));
    expect(decoder.takeUptakes()).toEqual([1]);
    decoder.send("And another");
    statuses(result(), init, replay("And another"));
    expect(decoder.takeUptakes()).toEqual([1]);
  });
});

it("begins a turn of its own as it takes the work up, before the prompt hooks", () => {
  const { statuses } = running();
  statuses(result(), rests);
  expect(statuses(background, works)).toEqual(["turn_started"]);
  expect(statuses(init, result(), rests)).toEqual(["turn_finished"]);
});

describe("a decoder opened inside a turn", () => {
  it("hears the end that the one before it was still waiting with", () => {
    const { decoder, statuses } = opened();
    decoder.resumeTurn();
    expect(statuses(rests)).toEqual(["turn_finished"]);
  });

  it("hears one end of the turn that goes on", () => {
    const { decoder, statuses } = opened();
    decoder.resumeTurn();
    expect(statuses(replay("One more thing"), result(), rests)).toEqual(["turn_finished"]);
    expect(decoder.takeTurnEnds()).toHaveLength(1);
  });
});

describe("a turn of a Claude Code that has not said its state", () => {
  it("ends with its result once every message was read", () => {
    const { decoder, statuses } = opened();
    decoder.send("Go");
    decoder.send("  Trim me \n");
    expect(statuses(init, replay("Go"), replay("Trim me"), result())).toEqual(["turn_finished"]);
  });

  it.each([{}, { terminal_reason: "hook_stopped" }])(
    "ends as the turn of a message written into it begins, as after a core was replaced",
    (fields) => {
      const { decoder, statuses } = opened();
      decoder.resumeTurn();
      decoder.send("One more thing");
      expect(statuses(result(fields))).toEqual([]);
      expect(statuses(init)).toEqual(["turn_finished", "turn_started"]);
      expect(statuses(replay("One more thing"), result())).toEqual(["turn_finished"]);
    },
  );

  it("ends once Claude Code says that it rests, when the message was refused", () => {
    const { decoder, statuses } = opened();
    decoder.resumeTurn();
    decoder.send("Refused");
    expect(statuses(result())).toEqual([]);
    expect(statuses(rests)).toEqual(["turn_finished"]);
  });

  it("begins one turn with several messages, which are repeated as one", () => {
    const { decoder, statuses } = opened();
    decoder.resumeTurn();
    decoder.send("One");
    decoder.send("Two");
    statuses(result());
    expect(statuses(init, replay("One\nTwo"), result())).toEqual([
      "turn_finished",
      "turn_started",
      "turn_finished",
    ]);
  });

  it("ends with its result for a command, which is never repeated", () => {
    const { decoder, statuses } = opened();
    decoder.send("/context");
    expect(statuses(init, result())).toEqual(["turn_finished"]);
  });

  it("keeps a message written before Claude Code said that the turn began", () => {
    const { decoder, statuses } = opened();
    decoder.send("Go");
    decoder.send("One more thing");
    expect(statuses(init, replay("Go"), result())).toEqual([]);
  });
});
