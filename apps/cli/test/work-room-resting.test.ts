import {
  askOwner,
  assignWork,
  EMPTY_WORK_LEDGER,
  foldWorkLedger,
  handWait,
  heldLandedWaits,
  heldRunWaits,
  landingCommits,
  ownerCallKeys,
  pendingWorkCalls,
  type WorkAgent,
  type WorkLedger,
  type WorkMove,
} from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { RestingRepositories } from "../src/work-room-resting.js";

/**
 * pli_420f7c4c: a look read every repository on each change of one. A repository now rests until
 * something may have moved in it (ADR-0980).
 */
const START = "2026-12-25T09:00:00.000Z";
const after = (seconds: number): string =>
  new Date(Date.parse(START) + seconds * 1000).toISOString();
const COMMIT = "a".repeat(40);
const WORK = "pli_000000000000000000000001";
const HARU: WorkAgent = { kind: "agent", agentId: "agt_haru", workspaceId: "wsp_room" };

type LedgerEvent =
  Parameters<typeof foldWorkLedger>[0] extends Iterable<infer Event> ? Event : never;

/** One piece of work of Haru, and what it waits for. */
class Records {
  ledger: WorkLedger = EMPTY_WORK_LEDGER;

  apply(move: WorkMove): this {
    if (!move.ok) throw new Error(move.code);
    this.ledger = foldWorkLedger(move.events, this.ledger);
    return this;
  }

  /** Haru's own work: a call to Haru is pending until {@link called}. */
  given(): this {
    return this.apply(
      assignWork(this.ledger, {
        itemId: WORK,
        by: HARU,
        to: HARU,
        parentId: null,
        title: "the work",
        doneWhen: "it is finished",
        after: [],
        now: START,
      }),
    );
  }

  called(): this {
    for (const { itemId, revision, agent } of pendingWorkCalls(this.ledger, START))
      this.ledger = foldWorkLedger(
        [
          {
            type: "plan.work.called",
            payload: {
              itemId,
              revision,
              agentId: agent.agentId,
              workspaceId: agent.workspaceId,
              deliveryId: "dlv_1",
            },
          } as LedgerEvent,
        ],
        this.ledger,
      );
    return this;
  }

  waits(on: "run" | "time" | "landed", until: string): this {
    const commit = on === "landed" ? { commit: COMMIT } : {};
    return this.apply(
      handWait(this.ledger, { itemId: WORK, agent: HARU, on, now: START, until, ...commit }),
    );
  }

  pushed(): this {
    const payload = { itemId: WORK, commit: COMMIT, ref: "refs/heads/x", landedRevision: null };
    this.ledger = foldWorkLedger(
      [{ type: "plan.work.pushed", payload } as LedgerEvent],
      this.ledger,
    );
    return this;
  }

  asked(): this {
    return this.apply(
      askOwner(this.ledger, {
        itemId: WORK,
        questionId: "pli_000000000000000000000002",
        by: HARU,
        title: "which one?",
        doneWhen: "the owner answers",
        now: START,
      }),
    );
  }
}
const DAY = after(24 * 3600);
const quiet = () => new Records().given().called().waits("time", DAY);

/** Repositories whose records stand at `heads`, looked at on this host's clock. */
class Looks {
  readonly heads = new Map<string, number>([["/a", 1]]);
  seconds = 0;
  readonly resting = new RestingRepositories({
    recordsHead: (root) => this.heads.get(root) ?? null,
    now: () => after(this.seconds),
  });

  /** A look at `seconds` that reads the repository if it does not rest; answers its rest. */
  at(
    seconds: number,
    ledger: WorkLedger,
    options: {
      readonly cause?: "records" | "sessions";
      readonly nextAt?: string | null;
      readonly asksAgain?: boolean;
    } = {},
  ) {
    const { cause = "records", nextAt = null, asksAgain = false } = options;
    this.seconds = seconds;
    this.resting.look(cause);
    const rest = this.resting.of("/a");
    if (rest === null)
      this.resting.read("/a", this.resting.headOf("/a"), ledger, { nextAt, asksAgain });
    return rest;
  }
}

describe("which repositories a look need not read (ADR-0980)", () => {
  it("reads a repository once while only its records can move it, whatever asks for a look", () => {
    const looks = new Looks();
    const { ledger } = quiet();
    expect(looks.at(0, ledger, { nextAt: DAY })).toBeNull();
    expect(looks.at(1, ledger)).toEqual({ until: DAY });
    expect(looks.at(3600, ledger)).toEqual({ until: DAY });
    expect(looks.at(3601, ledger, { cause: "sessions" })).toEqual({ until: DAY });
  });

  it("reads it again once its records changed, and once a time they name came", () => {
    const looks = new Looks();
    const { ledger } = quiet();
    looks.at(0, ledger);
    looks.heads.set("/a", 2);
    expect(looks.at(1, ledger, { nextAt: after(20) })).toBeNull();
    expect(looks.at(19, ledger)).toEqual({ until: after(20) });
    expect(looks.at(20, ledger)).toBeNull();
  });

  const outside: readonly (readonly [string, () => Records, (ledger: WorkLedger) => number])[] = [
    [
      "a call that waits for its agent",
      () => new Records().given(),
      (ledger) => pendingWorkCalls(ledger, START).length,
    ],
    ["a runner", () => quiet().waits("run", DAY), (ledger) => heldRunWaits(ledger).length],
    [
      "a commit it was handed to wait for",
      () => quiet().waits("landed", DAY),
      (ledger) => heldLandedWaits(ledger).length,
    ],
    ["a pushed head", () => quiet().pushed(), (ledger) => landingCommits(ledger).length],
    [
      "the owner's delegate",
      () => new Records().given().called().asked().called(),
      (ledger) => ownerCallKeys(ledger).length,
    ],
    [
      "the end of a wait it could not write",
      () => new Records().given().called().waits("time", after(0.5)),
      () => 1,
    ],
  ];
  it.each(outside)("asks again about %s, after 30 seconds and not before", (_, records, counts) => {
    const { ledger } = records();
    expect(counts(ledger)).toBe(1);
    // Each row waits for its own thing alone, so a kind that is forgotten fails its row.
    const kinds = [
      pendingWorkCalls(ledger, START),
      heldRunWaits(ledger),
      heldLandedWaits(ledger),
      landingCommits(ledger),
      ownerCallKeys(ledger),
    ];
    expect(kinds.filter((kind) => kind.length > 0).length).toBeLessThanOrEqual(1);
    const looks = new Looks();
    expect(looks.at(1, ledger)).toBeNull();
    // The look that skips it says when it is asked again, so a timer can wait for that.
    expect(looks.at(2, ledger)).toEqual({ until: after(31) });
    expect(looks.at(30.999, ledger)).toEqual({ until: after(31) });
    expect(looks.at(31, ledger)).toBeNull();
  });

  it("asks at once when something about the sessions asked for the look", () => {
    const looks = new Looks();
    const { ledger } = new Records().given();
    looks.at(0, ledger);
    expect(looks.at(1, ledger, { cause: "sessions" })).toBeNull();
    expect(looks.at(2, ledger)).toEqual({ until: after(31) });
  });

  it("asks again about what a look left that the records do not show", () => {
    const looks = new Looks();
    const { ledger } = quiet();
    looks.at(0, ledger, { asksAgain: true });
    expect(looks.at(1, ledger)).toEqual({ until: after(30) });
    expect(looks.at(30, ledger)).toBeNull();
  });

  it("names the sooner of a time of the records and the time it asks again", () => {
    const looks = new Looks();
    const { ledger } = new Records().given();
    looks.at(0, ledger, { nextAt: after(10) });
    expect(looks.at(1, ledger)).toEqual({ until: after(10) });
    const later = new Looks();
    later.at(0, ledger, { nextAt: after(40) });
    expect(later.at(1, ledger)).toEqual({ until: after(30) });
  });

  it("asks about every repository at the same look, so they do not wake each other in turn", () => {
    const looks = new Looks();
    looks.heads.set("/b", 1);
    const { ledger } = new Records().given();
    const left = { nextAt: null, asksAgain: false };
    looks.at(0, ledger);
    looks.at(20, ledger);
    looks.resting.read("/b", 1, ledger, left);
    // "/b" was read 10 seconds ago, and is asked again with "/a".
    looks.seconds = 30;
    looks.resting.look("records");
    expect([looks.resting.of("/a"), looks.resting.of("/b")]).toEqual([null, null]);
  });

  it("asks again when the clock moved backward", () => {
    const looks = new Looks();
    const { ledger } = new Records().given();
    looks.at(100, ledger);
    expect(looks.at(50, ledger)).toBeNull();
  });

  it("lets no repository rest whose records it cannot place", () => {
    const looks = new Looks();
    const { ledger } = quiet();
    looks.heads.clear();
    looks.at(0, ledger);
    expect(looks.at(1, ledger)).toBeNull();
    // It read, and then its store no longer does: that is not "unchanged".
    looks.heads.set("/a", 1);
    looks.at(2, ledger);
    looks.heads.clear();
    expect(looks.at(3, ledger)).toBeNull();
  });
});
