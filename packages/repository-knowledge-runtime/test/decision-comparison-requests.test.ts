import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { decisionTextHash, type DecisionComparisonRequest } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { requestedDecisions, seenDecisionRequests } from "../src/decision-comparison-requests.js";
import { inStore, OLDER, olderRecord, record, setup } from "./decision-comparison-fixture.js";
import { testNow } from "./utc-day-clock.js";

const DAY = 24 * 60 * 60_000;

describe("telling a request that arrived from one a pass has read (ADR-1065)", () => {
  const read: DecisionComparisonRequest = {
    checkout: "/a",
    path: "docs/0002.md",
    blob: "1",
    requestedAt: "2026-12-28T00:00:00.000Z",
  };
  const arrived = (request: DecisionComparisonRequest) => {
    const seen = seenDecisionRequests();
    seen.look([read]);
    return seen.arrived([read, request]);
  };

  it.each([
    ["another checkout", { checkout: "/b" }],
    ["another record", { path: "docs/0003.md" }],
    ["other bytes", { blob: "2" }],
  ])("takes %s for new", (_, change) => {
    expect(arrived({ ...read, ...change })).toBe(true);
  });

  it("does not take the same bytes asked again later for new", () => {
    expect(arrived({ ...read, requestedAt: "2026-12-28T01:00:00.000Z" })).toBe(false);
  });

  it("takes every request for new before the first look, and one that left for none", () => {
    expect(seenDecisionRequests().arrived([read])).toBe(true);
    const seen = seenDecisionRequests();
    seen.look([read]);
    expect(seen.arrived([])).toBe(false);
  });
});

describe("the order of requested decisions (ADR-1065)", () => {
  async function requests() {
    const { f, root, now } = await setup({ [OLDER]: olderRecord });
    /** Asks about `content`; the checkout holds it only when `stands`. */
    const ask = async (path: string, content: string, daysAgo: number, stands: boolean) => {
      const blob = execFileSync("git", ["-C", root, "hash-object", "-w", "--stdin"], {
        encoding: "utf8",
        input: content,
      }).trim();
      const requestedAt = new Date(testNow() - daysAgo * DAY).toISOString();
      inStore(root, (store) => store.request({ checkout: root, path, blob, requestedAt }));
      if (!stands) return;
      await mkdir(dirname(resolve(root, path)), { recursive: true });
      await writeFile(resolve(root, path), content);
    };
    const merged = new Map([[OLDER, decisionTextHash(olderRecord, "0001")]]);
    const order = async () => {
      const store = inStore(root, (opened) => opened.requests());
      const settled: string[] = [];
      const decisions = await requestedDecisions({
        store: {
          requests: () => store,
          settleRequest: ({ path }: { path: string }) => void settled.push(path),
        } as unknown as Parameters<typeof requestedDecisions>[0]["store"],
        seen: seenDecisionRequests(),
        root,
        merged,
        now: now(),
      });
      return { paths: decisions.map(({ path }) => path), settled };
    };
    return { f, ask, order };
  }
  const at = (adr: string) => `docs/specs/decisions/${adr}-new.md`;
  const text = (adr: string) => record(adr, "New", `A caller waits ${adr} minutes.`);

  it("puts new records first, then edits of merged ones, then what a checkout left", async () => {
    const { ask, order } = await requests();
    await ask(at("0005"), text("0005"), 5, false);
    await ask(OLDER, olderRecord.replace("ten minutes", "nine minutes"), 4, true);
    await ask(at("0004"), text("0004"), 3, true);
    await ask(at("0003"), text("0003"), 2, true);
    expect(await order()).toEqual({
      paths: [at("0004"), at("0003"), OLDER, at("0005")],
      settled: [],
    });
  });

  it("puts a record edited again since its request last, and keeps it", async () => {
    const { f, ask, order } = await requests();
    await ask(at("0004"), text("0004"), 3, true);
    await ask(at("0003"), text("0003"), 2, true);
    await f.write(at("0004"), text("0014").replace("ADR-0014", "ADR-0004"));
    expect(await order()).toEqual({ paths: [at("0003"), at("0004")], settled: [] });
  });

  it("drops one the default branch holds, and one older than its lifetime", async () => {
    const { ask, order } = await requests();
    await ask(OLDER, olderRecord, 1, true);
    await ask(at("0004"), text("0004"), 31, true);
    await ask(at("0003"), text("0003"), 29, true);
    const { paths, settled } = await order();
    expect(paths).toEqual([at("0003")]);
    expect(settled.sort()).toEqual([OLDER, at("0004")].sort());
  });
});
