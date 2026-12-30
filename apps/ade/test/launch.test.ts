import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { LAUNCH_VIEW_ID, launchLimitMs, launchReady } from "../src/app/App/launch";

describe("the launch view", () => {
  it("is the element the document draws before any script runs", () => {
    const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    expect(page.split(`id="${LAUNCH_VIEW_ID}"`)).toHaveLength(2);
  });

  const waiting = {
    connection: "connecting",
    listsSettled: false,
    teamSettled: false,
    viewsReady: true,
    budgetPassed: false,
  } as const;

  it("stays while the first lists load within the cold-start budget", () => {
    expect(launchReady(waiting)).toBe(false);
    expect(launchReady({ ...waiting, connection: "connected" })).toBe(false);
    expect(launchReady({ ...waiting, connection: "reconnecting" })).toBe(false);
  });

  it("leaves when the lists settle or the session host is unavailable", () => {
    const listed = { ...waiting, connection: "connected", listsSettled: true } as const;
    expect(launchReady({ ...listed, teamSettled: true })).toBe(true);
    // The agents would open above the conversations that already show (pli_64ef93d1).
    expect(launchReady(listed)).toBe(false);
    expect(launchReady({ ...waiting, connection: "unavailable" })).toBe(true);
  });

  it("stays while a view the first screen shows is loading, within the budget", () => {
    const loading = { ...waiting, listsSettled: true, teamSettled: true, viewsReady: false };
    expect(launchReady(loading)).toBe(false);
    expect(launchReady({ ...loading, connection: "unavailable" })).toBe(false);
    expect(launchReady({ ...loading, budgetPassed: true })).toBe(true);
  });

  it("never holds the first screen past the cold-start budget", () => {
    expect(launchLimitMs).toBe(500);
    expect(launchReady({ ...waiting, budgetPassed: true })).toBe(true);
  });
});
