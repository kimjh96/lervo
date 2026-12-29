import { describe, expect, it } from "vitest";

import { reportsBackground } from "@lervo/adapter-contract";

import { ClaudeHostedStreamDecoder } from "../src/index.js";

const encoder = new TextEncoder();

function line(value: unknown): Uint8Array {
  return encoder.encode(`${JSON.stringify(value)}\n`);
}

/** A `background_tasks_changed` line as Claude Code 2.1.330 wrote it on 2026-12-01. */
function changed(tasks: readonly Record<string, unknown>[]): Uint8Array {
  return line({ type: "system", subtype: "background_tasks_changed", tasks, session_id: "s" });
}

const sleeping = {
  task_id: "bulq0wkjq",
  run_id: "0mx4r88ed-909b0a1a",
  task_type: "local_bash",
  description: "Sleep 6 seconds then echo done in background",
};

describe("Claude Code's background work", () => {
  it("reports each change of the provider's task list outside the conversation", () => {
    let now = 1_000;
    const decoder = new ClaudeHostedStreamDecoder(() => now);
    expect(reportsBackground(decoder)).toBe(true);
    expect(decoder.takeBackground()).toBeNull();

    // A background report is no conversation output, so it never starts or holds a turn.
    expect(decoder.output(changed([sleeping]))).toEqual([]);
    expect(decoder.takeBackground()).toEqual([
      {
        id: "bulq0wkjq",
        kind: "command",
        description: "Sleep 6 seconds then echo done in background",
        startedAtMs: 1_000,
      },
    ]);
    expect(decoder.takeBackground()).toBeNull();

    // A task keeps the time it was first seen; a new one gets the time it appeared.
    now = 2_000;
    const watcher = { task_id: "m1", task_type: "local_agent", description: "Watch CI for #821" };
    decoder.output(changed([sleeping, watcher]));
    expect(decoder.takeBackground()).toEqual([
      expect.objectContaining({ id: "bulq0wkjq", startedAtMs: 1_000 }),
      expect.objectContaining({ id: "m1", kind: "subagent", startedAtMs: 2_000 }),
    ]);

    // The same list again changes nothing; the last task ending reports an empty list.
    decoder.output(changed([sleeping, watcher]));
    expect(decoder.takeBackground()).toBeNull();
    decoder.output(changed([]));
    expect(decoder.takeBackground()).toEqual([]);
  });

  it("reports an empty list it hears first, as after the core started again while a task ran", () => {
    const before = new ClaudeHostedStreamDecoder(() => 1_000);
    before.output(changed([sleeping]));
    expect(before.takeBackground()).toHaveLength(1);

    // The session keeps that task until a report says otherwise, and the new decoder knows none.
    const reopened = new ClaudeHostedStreamDecoder(() => 2_000);
    expect(reopened.takeBackground()).toBeNull();
    reopened.output(changed([]));
    expect(reopened.takeBackground()).toEqual([]);
    reopened.output(changed([]));
    expect(reopened.takeBackground()).toBeNull();
  });

  it("names subagents, bounds the list and each description, and skips malformed entries", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 5);
    const many = Array.from({ length: 40 }, (_, index) => ({
      task_id: `t${index}`,
      task_type: index === 0 ? "local_agent" : index === 1 ? "something_new" : "local_bash",
      description: "x".repeat(300),
    }));
    decoder.output(changed([{ task_type: "local_bash" }, many[0]!, many[0]!, ...many.slice(1)]));
    const tasks = decoder.takeBackground()!;
    expect(tasks).toHaveLength(32);
    expect(tasks[0]).toMatchObject({ id: "t0", kind: "subagent" });
    expect(tasks[1]).toMatchObject({ id: "t1", kind: "other" });
    expect(tasks.every((task) => task.description.length === 200)).toBe(true);
    // A report without a list is no report.
    decoder.output(line({ type: "system", subtype: "background_tasks_changed" }));
    expect(decoder.takeBackground()).toBeNull();
  });

  // The lines and their order are Claude Code 2.1.358's, as it wrote them on 2026-12-29.
  it("names a monitor by the call that started it, since its task type is a command's", () => {
    const decoder = new ClaudeHostedStreamDecoder(() => 7);
    const watch = { task_id: "bu2dj43zv", task_type: "local_bash", description: "tick watch" };
    const use = (id: string, name: string) =>
      line({
        type: "assistant",
        message: { id: `msg_${id}`, content: [{ type: "tool_use", id, name, input: {} }] },
        parent_tool_use_id: null,
      });
    const started = (task_id: string, tool_use_id: string) =>
      line({ type: "system", subtype: "task_started", task_id, tool_use_id });
    decoder.output(use("toolu_monitor", "Monitor"));
    decoder.output(changed([watch]));
    decoder.output(started("bu2dj43zv", "toolu_monitor"));
    expect(decoder.takeBackground()).toEqual([
      { id: "bu2dj43zv", kind: "monitor", description: "tick watch", startedAtMs: 7 },
    ]);
    // A command beside it stays a command, and the monitor stays one in every later report.
    decoder.output(use("toolu_bash", "Bash"));
    decoder.output(changed([watch, sleeping]));
    decoder.output(started("bulq0wkjq", "toolu_bash"));
    expect(decoder.takeBackground()?.map((task) => task.kind)).toEqual(["monitor", "command"]);
    decoder.output(changed([]));
    expect(decoder.takeBackground()).toEqual([]);
  });
});
