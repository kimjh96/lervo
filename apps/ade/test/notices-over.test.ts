import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { goesWhenOver, noticesOver } from "../src/features/conversation/model/notices-over";

const notice = (
  itemId: string,
  code: string,
  text?: string,
  message?: string,
): ConversationItem => ({
  kind: "lervo_notice",
  itemId,
  createdAtMs: 1,
  state: "complete",
  code,
  parameters: {
    ...(text === undefined ? {} : { text }),
    ...(message === undefined ? {} : { message }),
  },
});
const user = (itemId: string, text = "go on", createdAtMs = 1): ConversationItem => ({
  kind: "user_message",
  itemId,
  createdAtMs,
  state: "complete",
  text,
});
const over = (...items: ConversationItem[]) => [...noticesOver(items)];

describe("the notices that are over", () => {
  it("takes back that messages wait once the core answers", () => {
    const waits = notice("n1", "turns_waiting");
    expect(over(waits)).toEqual([]);
    expect(over(waits, notice("n2", "stop_unsaved"))).toEqual([]);
    expect(over(waits, notice("n2", "turns_waiting_over"))).toEqual(["n1"]);
    // A session host that was cut off took nothing back; what the core decoded since says it.
    expect(over(waits, user("u1"))).toEqual(["n1"]);
    expect(over(waits, notice("n2", "turns_waiting_over"), notice("n3", "turns_waiting"))).toEqual([
      "n1",
    ]);
  });

  it("takes back that a turn waits for memory once a turn runs, and shows it once an agent", () => {
    const waits = notice("n1", "work_waits_for_memory");
    expect(over(waits)).toEqual([]);
    expect(over(waits, notice("n2", "work_turn_late"))).toEqual([]);
    expect(over(waits, notice("n2", "work_waits_for_memory"))).toEqual(["n1"]);
    expect(over(waits, notice("ses_2:n1", "work_waits_for_memory"))).toEqual([]);
    expect(over(waits, user("ses_2:u1"))).toEqual([]);
    expect(over(waits, user("u1"))).toEqual(["n1"]);
    expect(over(waits, user("u1"), notice("n2", "work_waits_for_memory"))).toEqual(["n1"]);
  });

  it("shows one line for one stop, and the one that says the most", () => {
    const [app, core] = [notice("n1", "stop_unsaved"), notice("n2", "work_stop_unsaved")];
    expect(over(app, core)).toEqual(["n2"]);
    expect(over(core, notice("n3", "stop_unkept"))).toEqual(["n2"]);
    expect(over(notice("n3", "stop_unkept"), core)).toEqual(["n2"]);
    // The owner wrote in between, so this is another stop.
    expect(over(app, user("u1"), notice("n4", "stop_unsaved"))).toEqual([]);
    expect(over(app, notice("ses_2:n1", "stop_unsaved"))).toEqual([]);
  });

  it("shows each message nobody can tell about once, until the person writes there", () => {
    const first = notice("n1", "work_message_unsure", "Fix the build");
    const again = notice("n2", "work_message_unsure", "Fix the build");
    const other = notice("n3", "work_message_unsure", "Review it");
    expect(over(first, again, other)).toEqual(["n2"]);
    expect(over(first, again, other, user("ses_2:u1"))).toEqual(["n2"]);
    expect(over(first, again, other, user("u1")).toSorted()).toEqual(["n1", "n2", "n3"]);
  });

  it("tells two messages that start alike apart by their numbers", () => {
    const first = notice("n1", "work_message_unsure", "Fix the build", "msg_1");
    const other = notice("n2", "work_message_unsure", "Fix the build", "msg_2");
    const again = notice("n3", "work_message_unsure", "Fix the build", "msg_1");
    expect(over(first, other, again)).toEqual(["n3"]);
  });

  it("shows once that a repository has no work records", () => {
    expect(over(notice("n1", "work_inactive"), notice("n2", "work_inactive"))).toEqual(["n1"]);
  });

  // The conversation closes the room of a line that leaves only when it goes once it is over.
  it("marks every notice it takes back as one that goes", () => {
    const user1 = user("u1");
    const taken: readonly (readonly [code: string, items: readonly ConversationItem[]])[] = [
      ["turns_waiting", [notice("n1", "turns_waiting"), user1]],
      ["stop_unsaved", [notice("n1", "stop_unsaved"), notice("n2", "stop_unkept")]],
      ["work_stop_unsaved", [notice("n1", "work_stop_unsaved"), notice("n2", "stop_unkept")]],
      ["stop_unkept", [notice("n0", "stop_unkept"), notice("n1", "stop_unkept")]],
      ["work_message_unsure", [notice("n1", "work_message_unsure", "Fix the build"), user1]],
      ["work_inactive", [notice("n1", "work_inactive"), notice("n2", "work_inactive")]],
      ["work_waits_for_memory", [notice("n1", "work_waits_for_memory"), user1]],
    ];
    for (const [code, items] of taken) {
      expect(over(...items), code).toEqual(["n1"]);
      expect(goesWhenOver(notice("n1", code)), code).toBe(true);
    }
    expect(goesWhenOver(notice("n1", "work_turn_late"))).toBe(false);
    expect(goesWhenOver(user1)).toBe(false);
  });
});
