import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { createIntl, RawIntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import {
  checkHeld,
  type Holding,
  newMessageNumber,
  numberReply,
  replyTaken,
  ReplySending,
} from "../src/features/conversation/model/reply-sending";
import { FailureLine } from "../src/features/conversation/view/FailureLine";
import { activityText } from "../src/features/conversation/view/messages";
import { everyMessage } from "./every-message";

/** A saved draft, as the app keeps it across restarts. */
function drafts() {
  const kept = new Map<string, string>();
  return {
    kept,
    read: (key: string) => kept.get(key) ?? "",
    write: (key: string, text: string) => void kept.set(key, text),
  };
}

describe("a reply being sent", () => {
  it("goes out once however often Enter or send is pressed meanwhile", async () => {
    let sent = 0;
    let answer: () => void = () => undefined;
    const replies = new ReplySending(() => undefined);
    const send = () =>
      replies.send(
        () =>
          new Promise<void>((resolve) => {
            sent += 1;
            answer = resolve;
          }),
        () => undefined,
        () => undefined,
      );
    expect(send()).toBe(true);
    expect(replies.sending).toBe(true);
    expect(send()).toBe(false);
    expect(send()).toBe(false);
    answer();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toBe(1);
    expect(replies.sending).toBe(false);
  });

  it("leaves its words in the saved draft until the agent has them", async () => {
    const saved = drafts();
    saved.write("reply:wsp_1", "go on");
    let answer: (outcome?: unknown) => void = () => undefined;
    const replies = new ReplySending(() => undefined);
    replies.send(
      () => new Promise<void>((resolve) => (answer = resolve)),
      () => saved.write("reply:wsp_1", ""),
      () => undefined,
    );
    // The app ends here and starts again: the card reads its draft.
    expect(saved.read("reply:wsp_1")).toBe("go on");
    answer();
    await Promise.resolve();
    await Promise.resolve();
    expect(saved.read("reply:wsp_1")).toBe("");
  });

  it("keeps the words in the card when the reply comes back, and says why", async () => {
    const saved = drafts();
    saved.write("reply:wsp_1", "go on");
    const failures: unknown[] = [];
    const busy: boolean[] = [];
    const replies = new ReplySending((sending) => busy.push(sending));
    replies.send(
      () => Promise.reject(new Error("session_ended")),
      () => saved.write("reply:wsp_1", ""),
      (failure) => failures.push(failure),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(saved.read("reply:wsp_1")).toBe("go on");
    expect(failures).toHaveLength(1);
    expect(busy).toEqual([true, false]);
    expect(replies.sending).toBe(false);
  });
});

describe("a reply the card held when the app ended", () => {
  it("leaves the card once the agent has it, and never goes out twice", async () => {
    let sent = 0;
    let answer: (outcome: "written") => void = () => undefined;
    const replies = new ReplySending(() => undefined);
    const card: string[] = ["go on"];
    replies.resume(
      () => new Promise((resolve) => (answer = resolve)),
      (outcome) => {
        if (outcome === "written") card.push("");
      },
    );
    // The card reads only while the session host is asked: pressing send does nothing.
    expect(
      replies.send(
        async () => void (sent += 1),
        () => undefined,
        () => undefined,
      ),
    ).toBe(false);
    answer("written");
    await Promise.resolve();
    await Promise.resolve();
    expect(card.at(-1)).toBe("");
    expect(sent).toBe(0);
    expect(replies.sending).toBe(false);
  });

  it("says nothing is known when nothing answers", async () => {
    const heard: string[] = [];
    const replies = new ReplySending(() => undefined);
    replies.resume(
      () => Promise.reject(new Error("session_host_gone")),
      (outcome) => heard.push(outcome),
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(heard).toEqual(["unknown"]);
  });
});

describe("a message's number", () => {
  it("is msg_ and 24 hex digits", () => {
    expect(newMessageNumber((bytes) => bytes.fill(171))).toBe(`msg_${"ab".repeat(12)}`);
  });
});

describe("the number of a reply", () => {
  it("is kept beside the draft before anything is sent", () => {
    const kept: string[] = [];
    const numbering = numberReply(
      (messageId) => kept.push(messageId),
      () => "msg_first",
    );
    expect(kept).toEqual(["msg_first"]);
    expect(numbering?.first).toBe("msg_first");
    expect(numberReply(undefined)).toBeUndefined();
  });
});

describe("asking after a reply the card held when the app ended", () => {
  it("holds the card as checking until the answer, also when no answer comes", async () => {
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

  it("says on the working line what the card waits for while it reads only", () => {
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
