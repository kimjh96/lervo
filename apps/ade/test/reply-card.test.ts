import { describe, expect, it } from "vitest";

import { ReplySending } from "../src/features/conversation/model/reply-sending";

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
