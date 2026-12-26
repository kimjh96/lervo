// A change's words are kept before the change is written (pli_50ee5baf), so a change that is not
// written after all leaves none behind: the next call would carry words of nothing that happened
// (Bora, #2558). The core changes the records while the words are kept, as a wait's end could; another
// command waits until the change is written or refused (pli_37505f40).
import { assignWork, dropWork } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useSessionFixture } from "./agent-session-fixture.js";
import { assign, party, reviewed, ROOT, setup, type At } from "./work-own-words-fixture.js";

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
    const dropped: boolean[] = [];
    keeping.probe = async () => {
      const drop = { itemId, by: party(at.juno), aside: false };
      dropped.push((await at.coreWrites((ledger) => dropWork(ledger, drop))).ok);
    };
    const refused = await at.run(at.orin, "done", itemId, "--message", "It is fine.");
    expect(refused).toMatchObject({ code: 1, error: { code: "work_ended" } });
    expect(dropped).toEqual([true]);
    expect((await at.words(itemId)).map(({ text }) => text)).not.toContain("It is fine.");
  }, 60_000);

  it("leaves none when the records change at every try and the change gives up", async () => {
    const { at, review, ship } = await reviewed();
    const later: string[] = [];
    keeping.probe = async () => {
      // One more piece waits for the verdict, so it would call one more than it was decided to.
      const itemId = `pli_${String(later.length + 1).padStart(24, "2")}`;
      const piece = {
        ...{ itemId, by: party(at.juno), to: party(at.haru), parentId: ROOT, after: [review] },
        ...{ title: `Ship part ${itemId}`, doneWhen: "Shipped", now: new Date().toISOString() },
      };
      expect((await at.coreWrites((ledger) => assignWork(ledger, piece))).ok).toBe(true);
      later.push(itemId);
    };
    const verdict = ["--problem", "It drops a line.", "--message", "Ship without the empty line."];
    const gaveUp = await at.run(at.orin, "done", review, ...verdict);
    expect(gaveUp).toMatchObject({ code: 1, error: { code: "work_changed" } });
    expect(later.length).toBeGreaterThan(1);
    const kept = await Promise.all([review, ship, ...later].map(at.words));
    expect(kept.flat().filter(({ by }) => by.agentId === at.orin)).toEqual([]);
    expect(kept.map((words) => words.length)).toEqual([1, 1, ...later.map(() => 0)]);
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

describe("the same verdict sent by commands that overlap (Bora, pli_37505f40)", () => {
  type Sent = Awaited<ReturnType<At["run"]>>;
  const verdict = (at: At, review: string, n: number) =>
    at.run(at.orin, "done", review, "--problem", `Problem ${n}.`, "--message", `Message ${n}.`);
  /**
   * One verdict stands, and its words alone are kept with each agent it called. The others no longer
   * hold the review.
   */
  async function onlyTheWinnersWords(at: At, review: string, ship: string, sent: readonly Sent[]) {
    const won = sent.flatMap(({ code }, n) => (code === 0 ? [n] : []));
    expect(won).toHaveLength(1);
    const refused = sent.filter(({ code }) => code !== 0);
    expect(refused.map(({ error }) => error?.code)).toEqual(refused.map(() => "work_not_yours"));
    const orins = async (itemId: string) =>
      (await at.words(itemId)).filter(({ by }) => by.agentId === at.orin).map(({ text }) => text);
    expect(await orins(review)).toEqual([`Problem ${won[0]}.`]);
    expect(await orins(ship)).toEqual([`Message ${won[0]}.`]);
  }

  it("keeps the words of the one that stands when another starts while they are kept", async () => {
    const { at, review, ship } = await reviewed();
    let rival: Promise<Sent> | null = null;
    keeping.probe = async () => {
      if (rival !== null) return;
      rival = verdict(at, review, 1);
      // Long enough for the other command to change the records, were it let through.
      await Promise.race([rival, new Promise((resolve) => setTimeout(resolve, 3_000))]);
    };
    const first = await verdict(at, review, 0);
    await onlyTheWinnersWords(at, review, ship, [first, await rival!]);
  }, 60_000);

  it.each([4, 3, 2])(
    "keeps the words of the one that stands of %i sent at once",
    async (count) => {
      const { at, review, ship } = await reviewed();
      const sent = Array.from({ length: count }, (_, n) => verdict(at, review, n));
      await onlyTheWinnersWords(at, review, ship, await Promise.all(sent));
    },
    60_000,
  );
});
