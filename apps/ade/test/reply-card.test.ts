import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createIntl, RawIntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import {
  checkHeld,
  type Holding,
  replyTaken,
} from "../src/features/conversation/model/reply-sending";
import { newMessageNumber } from "../src/features/conversation/model/message-number";
import { FailureLine } from "../src/features/conversation/view/FailureLine/FailureLine";
import { activityText } from "../src/features/conversation/view/messages";
import { everyMessage } from "./every-message";

describe("a message's number", () => {
  it("is msg_ and 24 hex digits", () => {
    expect(newMessageNumber((bytes) => bytes.fill(171))).toBe(`msg_${"ab".repeat(12)}`);
  });
});

describe("asking after a reply on its way when the app ended", () => {
  it("holds the working line as checking until the answer, also when no answer comes", async () => {
    const seen: string[] = [];
    const hold = (holding: Holding) => {
      seen.push(holding);
      return () => void seen.push("released");
    };
    let answer: (outcome: string) => void = () => undefined;
    const asking = checkHeld(hold, () => new Promise<string>((resolve) => (answer = resolve)));
    expect(seen).toEqual(["checking"]);
    answer("written");
    await expect(asking).resolves.toBe("written");
    expect(seen).toEqual(["checking", "released"]);
    await expect(checkHeld(hold, () => Promise.reject(new Error("gone")))).rejects.toThrow("gone");
    expect(seen).toEqual(["checking", "released", "checking", "released"]);
  });
});

describe("a sent reply on the working line", () => {
  const lanes = [
    { agentId: "agt_haru", sessionId: "ses_haru" },
    { agentId: "agt_orin", sessionId: "ses_orin" },
  ];
  const working =
    (...sessions: string[]) =>
    (sessionId: string) =>
      sessions.includes(sessionId);

  it("lets go of a reply to the lead once the lead works", () => {
    const sent = { source: "room", to: null };
    expect(replyTaken(sent, false, lanes, working("ses_haru"))).toBe(false);
    expect(replyTaken(sent, true, lanes, working())).toBe(true);
  });

  // A routed send returned before the reply was marked sent, so the line went empty until the
  // routed agent's status came, and folded and opened again.
  it("holds a routed reply until an agent it went to works, not the lead", () => {
    const sent = { source: "room", to: ["agt_haru"] };
    expect(replyTaken(sent, true, lanes, working())).toBe(false);
    expect(replyTaken(sent, false, lanes, working("ses_orin"))).toBe(false);
    expect(replyTaken(sent, false, lanes, working("ses_haru"))).toBe(true);
  });
});

describe("the reply card's words (Mira's words.md, \"Reply card while a message is sent\")", () => {
  const intl = createIntl({ locale: "en", messages: everyMessage });

  it("says on the working line what a sent reply waits for", () => {
    expect(activityText(intl, { kind: "sending" })).toBe("Sending your message");
    expect(activityText(intl, { kind: "reopening" })).toBe("Starting the agent");
    expect(activityText(intl, { kind: "checking" })).toBe("Checking your last message");
  });

  it("says that a reply came back without its code", () => {
    const failed = intl.formatMessage(
      { id: "conversation.reply.failed" },
      { code: "session_ended" },
    );
    expect(failed).toBe("Your message did not reach the agent, so it is back here. Send it again.");
  });

  it.each([
    ["conversation.reply.images_lost", "its image.", "its 2 images."],
    ["conversation.reply.unsure.images_lost", "its image.", "its 2 images."],
    ["conversation.reply.partly.images_lost", "bring back its image", "bring back its 2 images"],
  ])("says that images did not come back, one or more: %s", (id, one, more) => {
    expect(intl.formatMessage({ id }, { images: 1 })).toContain(one);
    expect(intl.formatMessage({ id }, { images: 2 })).toContain(more);
  });
});

describe('a failed reply\'s line (ADE convention, "Core failures stay visible")', () => {
  it("reads as a sentence, with its code a press away", () => {
    const intl = createIntl({ locale: "en", messages: everyMessage });
    const failure = {
      id: "conversation.reply.failed",
      code: "core_failed",
      parameters: { stage: "decoder" },
      key: "failure_1",
    };
    const line = renderToString(
      createElement(RawIntlProvider, { value: intl }, createElement(FailureLine, { failure })),
    );
    expect(line).toContain("Your message did not reach the agent, so it is back here.");
    expect(line).toContain('aria-expanded="false"');
    expect(line).toContain('role="alert"');
    expect(line).not.toContain("core_failed");
  });
});
