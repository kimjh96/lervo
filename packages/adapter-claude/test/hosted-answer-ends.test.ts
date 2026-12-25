import { describe, expect, it } from "vitest";

import { ANSWER_HELD, type HostedDecodedEvent, reportsAnswerEnds } from "@lervo/adapter-contract";

import { ClaudeHostedStreamDecoder } from "../src/index.js";

const encoder = new TextEncoder();

function decoder() {
  const made = new ClaudeHostedStreamDecoder(() => Date.parse("2026-12-07T03:00:00.000Z"));
  return {
    made,
    write: (...values: unknown[]) =>
      made.output(encoder.encode(values.map((value) => `${JSON.stringify(value)}\n`).join(""))),
  };
}
const stream = (event: object) => ({ type: "stream_event", event });
const start = (id: string) => stream({ type: "message_start", message: { id } });
const stopped = (reason: string) =>
  stream({ type: "message_delta", delta: { stop_reason: reason } });
const line = (id: string | undefined, content: object[], stop: string | null = null) => ({
  type: "assistant",
  message: { ...(id === undefined ? {} : { id }), stop_reason: stop, content },
});
const said = (text: string) => ({ type: "text", text });
const tool = (id: string) => ({ type: "tool_use", id, name: "Bash", input: { command: "ls" } });
const held = {
  type: "system",
  subtype: "stop_hook_summary",
  hookErrors: ["Lervo: name the next step"],
};

// pli_f04ac257, Bora on #1353: a Stop hook held a turn after its answer was shown, and the agent
// ended with one short line. The call must carry the held answer, named or not.
describe("which Claude Code messages ended an answer (pli_f04ac257)", () => {
  it("names a streamed answer the model stopped, held or not, and no text before a tool call", () => {
    const { made, write } = decoder();
    expect(reportsAnswerEnds(made)).toBe(true);
    write(
      start("m1"),
      line("m1", [said("Reading the diff first.")]),
      line("m1", [tool("t1")]),
      stopped("tool_use"),
      start("m2"),
      line("m2", [said("Noel, please review #1353.")]),
      stopped("end_turn"),
      held,
    );
    expect(made.takeAnswerEnds()).toEqual(["Noel, please review #1353."]);
    expect(made.takeAnswerEnds()).toEqual([]);
    write(start("m3"), line("m3", [tool("t2")]), stopped("tool_use"));
    write(start("m4"), line("m4", [said("Recorded.")]), stopped("end_turn"), { type: "result" });
    expect(made.takeAnswerEnds()).toEqual(["Recorded."]);
  });

  it("names an answer whose stop streamed before its full line, and one whose line says it", () => {
    const { made, write } = decoder();
    write(start("m1"), stopped("end_turn"), line("m1", [said("Stopped first.")]));
    write(line("m2", [said("Not streamed.")], "end_turn"));
    write(line(undefined, [said("No ID.")], "end_turn"), line(undefined, [said("Next.")]));
    expect(made.takeAnswerEnds()).toEqual(["Stopped first.", "Not streamed.", "No ID."]);
  });

  it("names no answer that a tool call followed, and none of a subagent", () => {
    const { made, write } = decoder();
    write(line("m1", [said("Running it."), tool("t1")], "end_turn"));
    write({ ...line("m2", [said("A subagent's answer.")], "end_turn"), parent_tool_use_id: "t1" });
    expect(made.takeAnswerEnds()).toEqual([]);
  });
});

// ADR-0981: the words a held turn ends with stand below its answer; the notice says which is which.
describe("which answer a Stop hook held (ADR-0981)", () => {
  /** The line Claude Code 2.1.354 streams when a Stop hook blocks, observed on 2026-12-25. */
  const feedback = (event = "Stop") => ({
    type: "user",
    isSynthetic: true,
    hook_feedback: { event, text_at: 20 },
    message: { role: "user", content: [{ type: "text", text: "Stop hook feedback:\nname it" }] },
  });
  const answer = (id: string, words: string) => [
    start(id),
    line(id, [said(words)]),
    stopped("end_turn"),
  ];
  const notices = (events: readonly HostedDecodedEvent[]) =>
    events.flatMap((event) =>
      event.kind === "item" && event.content.kind === "lervo_notice" ? [event.content] : [],
    );
  const mark = { kind: "lervo_notice", code: ANSWER_HELD, parameters: {} };

  it("marks a held answer once, however many hooks held it, and a later one again", () => {
    const { write } = decoder();
    expect(notices(write(...answer("m1", "The answer."), feedback(), feedback()))).toEqual([mark]);
    expect(notices(write(...answer("m2", "Recorded."), feedback()))).toEqual([mark]);
    expect(
      notices(
        write(...answer("m3", "Done."), { type: "result", subtype: "success", is_error: false }),
      ),
    ).toEqual([]);
  });

  it("marks nothing for another event's feedback, an unmarked line, or no answer before it", () => {
    const { write } = decoder();
    expect(notices(write(feedback()))).toEqual([]);
    const { hook_feedback: _mark, ...unmarked } = feedback();
    expect(
      notices(write(...answer("m1", "The answer."), feedback("PostToolUse"), unmarked)),
    ).toEqual([]);
    expect(notices(write(start("m2"), line("m2", [tool("t1")]), feedback()))).toEqual([]);
  });
});
