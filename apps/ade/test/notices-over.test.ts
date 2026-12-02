import type { ConversationItem } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { clippedWords } from "../src/features/conversation/model/clipped-words";
import { noticesOver } from "../src/features/conversation/model/notices-over";
import { showSending, withSending } from "../src/features/conversation/model/sending";
import { useConversationStore } from "../src/features/conversation/model/store";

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
});

describe("a message the closed line shows", () => {
  it("cuts it between words", () => {
    expect(clippedWords("Fix  the\nbuild", 160)).toBe("Fix the build");
    expect(clippedWords("Fix the build", 9)).toBe("Fix the…");
    expect(clippedWords("Fix the build", 7)).toBe("Fix the…");
    expect(clippedWords("한글👍한글", 3)).toBe("한글👍…");
  });
});

describe("a message written while the agent is being stopped", () => {
  beforeEach(() => useConversationStore.setState({ sending: [] }));
  const shown = (...items: ConversationItem[]) => {
    const window = { items, hasEarlier: false, hasLater: false };
    const { sending } = useConversationStore.getState();
    return withSending(window, sending).items.map((item) => ("text" in item ? item.text : ""));
  };

  it("shows at once, and the session's own copy takes its place", () => {
    const earlier = user("u0", "go on", 1);
    const gone = showSending("go on", [], 10_000);
    expect(shown(earlier)).toEqual(["go on", "go on"]);
    expect(shown(earlier, user("u1", "go on", 9_500))).toEqual(["go on", "go on"]);
    const second = showSending("go on", [], 10_001);
    expect(shown(user("u1", "go on", 10_000))).toEqual(["go on", "go on"]);
    second();
    gone();
    expect(shown(earlier)).toEqual(["go on"]);
  });
});
