// A change's words are kept before the change is written (pli_50ee5baf), so a change that is not
// written after all leaves none behind: the next call would carry words of nothing that happened
// (Bora, #2558). Another agent changes the records while the words are kept, as a real one could.
import { afterEach, describe, expect, it, vi } from "vitest";

import { useSessionFixture } from "./agent-session-fixture.js";
import { assign, reviewed, setup, shipAfter } from "./work-own-words-fixture.js";

useSessionFixture();

/** Runs before each record's words are kept, once set. */
const keeping = vi.hoisted(() => ({ probe: null as (() => Promise<void>) | null }));
vi.mock("../src/work-words-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/work-words-store.js")>();
  return {
    ...actual,
    keepWorkWords: async (...args: Parameters<typeof actual.keepWorkWords>) => {
      const probe = keeping.probe;
      // What the probe itself says is kept as usual.
      keeping.probe = null;
      await probe?.();
      keeping.probe = probe;
      return actual.keepWorkWords(...args);
    },
  };
});
afterEach(() => {
  keeping.probe = null;
});

describe("the words of a change that is not written (Bora, #2558)", () => {
  it("leaves none when the work ended meanwhile and the change is refused", async () => {
    const at = await setup();
    const { itemId } = (await assign(at, "--message", "Look first.")).record!;
    const dropped: number[] = [];
    keeping.probe = async () => {
      dropped.push((await at.run(at.juno, "drop", itemId, "--message", "Not needed.")).code);
    };
    const refused = await at.run(at.orin, "done", itemId, "--message", "It is fine.");
    expect(refused).toMatchObject({ code: 1, error: { code: "work_ended" } });
    expect(dropped).toEqual([0]);
    expect((await at.words(itemId)).map(({ text }) => text)).not.toContain("It is fine.");
  }, 60_000);

  it("leaves none when the records change at every try and the change gives up", async () => {
    const { at, review, ship } = await reviewed();
    const later: string[] = [];
    keeping.probe = async () => {
      // One more piece waits for the verdict, so it would call one more than it was decided to.
      const piece = await shipAfter(at, review, `Ship part ${later.length + 1}`);
      later.push(piece.record!.itemId);
    };
    const verdict = ["--problem", "It drops a line.", "--message", "Ship without the empty line."];
    const gaveUp = await at.run(at.orin, "done", review, ...verdict);
    expect(gaveUp).toMatchObject({ code: 1, error: { code: "work_changed" } });
    expect(later.length).toBeGreaterThan(1);
    const kept = await Promise.all([review, ship, ...later].map(at.words));
    expect(kept.flat().filter(({ by }) => by.agentId === at.orin)).toEqual([]);
    expect(kept.every((words) => words.length === 1)).toBe(true);
  }, 60_000);

  it("says that a message was not kept, and the call waits for the turn's last one", async () => {
    const at = await setup();
    keeping.probe = async () => {
      throw new Error("no space left on device");
    };
    const { code, record, warnings } = await assign(at, "--message", "Look first.");
    expect(code).toBe(0);
    expect(warnings?.join("\n")).toContain("your message was not kept (no space left on device)");
    expect(await at.room.due()).toEqual([]);
    expect(at.traces.join("\n")).toContain(`reason=writing item=${record!.itemId}`);
    const [turn] = await at.ended(at.juno, "Orin, look at the empty line.");
    expect(turn?.text).toContain("Orin, look at the empty line.");
  }, 60_000);
});
