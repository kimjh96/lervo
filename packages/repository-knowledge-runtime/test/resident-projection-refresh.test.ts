import { expect, it, vi } from "vitest";

import { reportedRefresh, residentProjectionOffers } from "../src/resident-projection-refresh.js";

it("reports a failed refresh, but not one that the resident's own stop ended", async () => {
  const resident = new AbortController();
  const failures: unknown[] = [];
  let fail!: (error: Error) => void;
  const refresh = reportedRefresh(
    () => new Promise((_resolve, reject) => (fail = reject)),
    { movedAt: () => new Date() },
    resident.signal,
    (error, subject) => failures.push([(error as Error).message, subject]),
  );
  const failed = refresh();
  fail(new Error("no snapshot"));
  expect(await failed).toBe(false);
  expect(failures).toEqual([["no snapshot", "health_refresh"]]);

  const stopped = refresh();
  resident.abort();
  fail(new Error("stopped"));
  expect(await stopped).toBe(false);
  expect(await refresh()).toBe(false);
  expect(failures).toHaveLength(1);
});

/** Offers whose refreshes end only when the test ends them. */
function heldOffers() {
  const resident = new AbortController();
  const ran: { ageOnly?: boolean }[] = [];
  const ends: (() => void)[] = [];
  const onDue = vi.fn();
  const refresher = Object.assign(
    (options: { ageOnly?: boolean } = {}) => {
      ran.push(options);
      return new Promise<void>((resolve) => ends.push(resolve));
    },
    { nextDueAt: () => ran.length },
  );
  const offers = residentProjectionOffers({ refresher, signal: resident.signal, onDue });
  const end = async () => {
    ends.at(-1)!();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { resident, ran, onDue, offers, end };
}

it("offers once more after a refresh, however many changes came meanwhile", async () => {
  const { ran, onDue, offers, end } = heldOffers();
  offers.offer();
  offers.offer();
  offers.offer();
  expect(ran).toHaveLength(1);
  await end();
  expect(ran).toHaveLength(2);
  await end();
  expect(ran).toHaveLength(2);
  expect(onDue.mock.calls).toEqual([[1], [2]]);
  offers.offer();
  expect(ran).toHaveLength(3);
  await end();
});

it("lets the refresh under way stand for an age-only offer, and keeps a change's offer whole", async () => {
  const { ran, offers, end } = heldOffers();
  offers.offer({ ageOnly: true });
  offers.offer({ ageOnly: true });
  await end();
  expect(ran).toEqual([{ ageOnly: true }]);
  offers.offer({ ageOnly: true });
  offers.offer();
  await end();
  expect(ran).toEqual([{ ageOnly: true }, { ageOnly: true }, {}]);
  await end();
});

it("settles with the refresh under way and starts no other once the resident stops", async () => {
  const { resident, ran, offers, end } = heldOffers();
  offers.offer();
  offers.offer();
  resident.abort();
  const settled = vi.fn();
  const settling = offers.settled().then(settled);
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).not.toHaveBeenCalled();
  await end();
  await settling;
  expect(ran).toHaveLength(1);
});
