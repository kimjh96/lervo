import type { EventEnvelope } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  lastTurnEndedAt,
  lastTurnsByDigest,
  TURN_WINDOW_MS,
} from "../src/conversation-sweep-turns.js";

const now = Date.parse("2026-12-02T12:00:00Z");
const daysAgo = (days: number) => new Date(now - days * 24 * 60 * 60 * 1000).toISOString();

/** Turn events of `digests` at `ages` days ago, oldest first, as the store keeps them. */
function turns(entries: readonly [string, number][]): EventEnvelope[] {
  return entries.map(
    ([digest, age], index) =>
      ({
        seq: index + 1,
        occurredAt: daysAgo(age),
        type: "terminal.turn.observed",
        payload: { providerSessionDigest: digest },
      }) as unknown as EventEnvelope,
  );
}

/** A store that answers newest-first pages and counts how many events it handed out. */
function store(events: EventEnvelope[]) {
  let read = 0;
  return {
    read: () => read,
    events: {
      list: () => {
        throw new Error("a newest-first store is never paged forward");
      },
      listNewestFirst: (options: { beforeSeq?: number; limit?: number }) => {
        const page = events
          .filter((event) => options.beforeSeq === undefined || event.seq < options.beforeSeq)
          .reverse()
          .slice(0, options.limit ?? 100);
        read += page.length;
        return page;
      },
    },
  };
}

describe("when each session's last turn ended", () => {
  it("keeps the newest turn of each digest within 8 days and stops at the first older event", () => {
    const history = store(
      turns([
        ["old", 30],
        ["a", 9],
        ["a", 3],
        ["b", 2],
        ["a", 1],
      ]),
    );
    const turnsRead = lastTurnsByDigest(history.events, now);
    expect(turnsRead).toEqual({
      last: new Map([
        ["a", Date.parse(daysAgo(1))],
        ["b", Date.parse(daysAgo(2))],
      ]),
      complete: true,
    });
    // It reads back to the first event outside the window, not the 30-day-old one before it.
    expect(history.read()).toBe(5);
  });

  it("names a conversation's newest turn, a new conversation's listing, or the window's start", () => {
    const last = { last: new Map([["a", Date.parse(daysAgo(1))]]), complete: true };
    expect(lastTurnEndedAt(last, ["a", "b"], null, now)).toBe(daysAgo(1));
    // No turn yet, listed an hour ago: not quiet.
    const hourAgo = new Date(now - 60 * 60 * 1000).toISOString();
    expect(lastTurnEndedAt(last, ["c"], hourAgo, now)).toBe(hourAgo);
    // No turn in the window and listed long ago: quieter than the longest wait.
    expect(lastTurnEndedAt(last, ["c"], daysAgo(20), now)).toBe(
      new Date(now - TURN_WINDOW_MS).toISOString(),
    );
  });

  it("says when the page bound stopped it, and then takes a session it never reached as just used", () => {
    // 40 full pages of one busy session's turns, all within the window.
    const busy = Array.from({ length: 40 * 500 + 1 }, (): [string, number] => ["busy", 1]);
    const read = lastTurnsByDigest(store(turns(busy)).events, now);
    expect(read.complete).toBe(false);
    expect(lastTurnEndedAt(read, ["quiet"], null, now)).toBe(new Date(now).toISOString());
    expect(lastTurnEndedAt(read, ["busy"], null, now)).toBe(daysAgo(1));
  });
});
