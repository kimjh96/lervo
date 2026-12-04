// ADR-0717: the host check slots admit fewer than the cap, oldest first, and stop counting dead or
// silent owners. Fake holders only: no process runs.
import { describe, expect, it } from "vitest";

import {
  CHECK_SLOT_SILENT_MS,
  type CheckSlotTicket,
  checkSlotStanding,
  checkSlotTicketLive,
  defaultCheckSlotCap,
} from "../src/check-slot-admission.js";

const now = 1_000_000;
const ticket = (
  name: string,
  requestedAt: number,
  admittedAt: number | null = null,
  ownerPid = 100,
): CheckSlotTicket => ({ ticket: name, ownerPid, requestedAt, lastSeenAt: now, admittedAt });

describe("check slot admission (ADR-0717)", () => {
  it("derives the default cap from a third of the host's parallelism, at least one", () => {
    expect(defaultCheckSlotCap(10)).toBe(3);
    expect(defaultCheckSlotCap(16)).toBe(5);
    expect(defaultCheckSlotCap(2)).toBe(1);
    expect(defaultCheckSlotCap(1)).toBe(1);
  });

  it("admits while fewer than the cap hold, oldest waiting ticket first", () => {
    const live = [
      ticket("held-1", 1, 5),
      ticket("held-2", 2, 6),
      ticket("late", 30),
      ticket("early", 10),
    ];
    expect(checkSlotStanding(live, 3, "early")).toEqual({ admitted: true });
    expect(checkSlotStanding(live, 3, "late")).toEqual({
      admitted: false,
      place: 2,
      holding: 2,
      waiting: 2,
    });
    expect(checkSlotStanding(live, 4, "late")).toEqual({ admitted: true });
  });

  it("keeps a holder admitted even when the cap was lowered below the holders", () => {
    const live = [ticket("held-1", 1, 5), ticket("held-2", 2, 6), ticket("waiting", 3)];
    expect(checkSlotStanding(live, 1, "held-2")).toEqual({ admitted: true });
    expect(checkSlotStanding(live, 1, "waiting")).toMatchObject({ admitted: false, place: 1 });
  });

  it("puts a ticket not yet listed at the end of the line", () => {
    const live = [ticket("held", 1, 2), ticket("waiting", 3)];
    expect(checkSlotStanding(live, 1, "new")).toEqual({
      admitted: false,
      place: 2,
      holding: 1,
      waiting: 2,
    });
  });

  it("stops counting a ticket whose owner died or fell silent, whatever its process ID now is", () => {
    const alive = (pid: number) => pid !== 404;
    expect(checkSlotTicketLive(ticket("fresh", 1, 2), now, alive)).toBe(true);
    expect(checkSlotTicketLive(ticket("dead", 1, 2, 404), now, alive)).toBe(false);
    const silent = { ...ticket("reused", 1, 2), lastSeenAt: now - CHECK_SLOT_SILENT_MS };
    expect(checkSlotTicketLive(silent, now, alive)).toBe(false);
  });
});
