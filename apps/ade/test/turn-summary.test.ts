import type { TurnSummary } from "@lervo/session-host-contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it, vi } from "vitest";

import { elapsedOf } from "../src/features/conversation/model/elapsed";
import {
  createTurnSummariesStore,
  turnSummarizer,
  type Summarize,
} from "../src/features/conversation/model/turn-summaries";
import { TurnSummariesProvider } from "../src/features/conversation/view/TurnSummariesProvider";
import { RequestFailure, type ApplicationCommands } from "../src/ports";
import { TurnSummaryLine } from "../src/features/conversation/view/TurnSummaryLine";
import { everyMessage } from "./every-message";

const summary: TurnSummary = {
  given: { documents: 1, workstreamRevision: 5 },
  searched: { documents: 2, paths: ["docs/a.md", "docs/b.md"] },
  cited: 1,
  outcome: {
    repositoryChanged: true,
    changedPaths: 3,
    workstreamRevision: 6,
    completion: "allowed",
  },
  usage: { inputTokens: 518808, cachedInputTokens: 481145, outputTokens: 6846, costUsd: 0.97 },
};

/** The line of turn `t1`, where `core` says how the core answers for it. */
const renderLine = (
  core:
    | { readonly ready: TurnSummary | null; readonly opened?: string[] }
    | "answering"
    | "keeps no summaries",
  elapsedMs?: number,
) =>
  renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", messages: everyMessage },
      createElement(
        TurnSummariesProvider,
        typeof core === "string"
          ? {
              conversation: {},
              summarize:
                core === "answering" ? async (windows) => windows.map(() => null) : undefined,
            }
          : {
              conversation: {},
              summarize: async (windows) => windows.map(() => core.ready),
              ready: { t1: core.ready },
              opened: core.opened ?? [],
            },
        createElement(TurnSummaryLine, { turn: "t1", window: { startedAtMs: 1 }, elapsedMs }),
      ),
    ),
  );

const render = (value: TurnSummary | null, opened: string[] = [], elapsedMs?: number) =>
  renderLine({ ready: value, opened }, elapsedMs);

describe("elapsed units", () => {
  it("keeps at most the two largest units that are not zero, and no seconds past an hour", () => {
    expect(elapsedOf(60_000)).toEqual({ shape: "m", hours: 0, minutes: 1, seconds: 0 });
    expect(elapsedOf(3_600_000)).toEqual({ shape: "h", hours: 1, minutes: 0, seconds: 0 });
    expect(elapsedOf(3_661_000)).toEqual({ shape: "hm", hours: 1, minutes: 1, seconds: 1 });
  });

  it("reads nothing at all as 0s, the one case where every unit is zero", () => {
    expect(elapsedOf(0)).toEqual({ shape: "s", hours: 0, minutes: 0, seconds: 0 });
    expect(elapsedOf(-5)).toEqual({ shape: "s", hours: 0, minutes: 0, seconds: 0 });
  });

  it("rounds down, so 59.6 seconds reads as 59s and never longer than it was", () => {
    expect(elapsedOf(59_600)).toEqual({ shape: "s", hours: 0, minutes: 0, seconds: 59 });
  });

  it("counts past a day in hours, so 90060 seconds reads as 25h 1m", () => {
    expect(elapsedOf(90_000_000)).toEqual({ shape: "h", hours: 25, minutes: 0, seconds: 0 });
    expect(elapsedOf(90_060_000)).toEqual({ shape: "hm", hours: 25, minutes: 1, seconds: 0 });
  });
});
describe("the Lervo turn summary", () => {
  it("shows what the turn did beyond the usual on one line, closed", () => {
    const closed = render(summary);
    for (const fact of [
      "2 documents found",
      "1 document given",
      "1 cited",
      "3 files changed",
      "Workstream updated",
    ])
      expect(closed).toContain(fact);
    expect(closed).toContain('aria-expanded="false"');
    // Usage waits in the card.
    expect(closed).not.toContain("list price");
  });

  it("opens to the card of what was given, used, changed, and spent", () => {
    const opened = render(summary, ["t1"]);
    for (const text of [
      "Given to the agent",
      "Revision 5",
      "Found by search",
      "docs/b.md",
      "Updated to revision 6",
      "518.8K input (481.1K cached) · 6.8K output · ≈ $0.97 (list price)",
    ])
      expect(opened).toContain(text);
  });

  it("reads an ordinary turn as its time alone, and shows nothing for a turn the core did not record", () => {
    const ordinary: TurnSummary = {
      given: { documents: 0 },
      searched: { documents: 0, paths: [] },
      cited: 0,
      outcome: { repositoryChanged: false, completion: "allowed" },
    };
    expect(render(ordinary, [], 12_400)).toContain(">12s<");
    expect(render(ordinary, [], 185_000)).toContain(">3m 5s<");
    // A unit that is zero stays out, and past an hour the seconds do too.
    for (const [ms, shown] of [
      [59_000, "59s"],
      [60_000, "1m"],
      [65_000, "1m 5s"],
      [3_599_000, "59m 59s"],
      [3_600_000, "1h"],
      [3_661_000, "1h 1m"],
      [7_380_000, "2h 3m"],
      [59_600, "59s"],
      [90_060_000, "25h 1m"],
    ] as const)
      expect(render(ordinary, [], ms)).toContain(`>${shown}<`);
    expect(render(summary, [], 48_000)).toMatch(/>48s<.*2 documents found/u);
    // Without a time, the line still opens to the card, which shows only what it has.
    expect(render(ordinary)).toContain("Details");
    const card = render(ordinary, ["t1"]);
    expect(card).not.toContain("Used by the agent");
    expect(card).not.toContain("Outcome");
    expect(card).not.toContain("None");
    expect(render(null)).not.toContain("<button");
  });

  it("shows the turn's time whether or not the core summarizes the turn", () => {
    for (const core of [{ ready: null }, "keeps no summaries", "answering"] as const) {
      const line = renderLine(core, 12_400);
      expect(line).toContain(">12s<");
      // Without a summary there is no card to open.
      expect(line).not.toContain("<button");
    }
  });

  it("takes no space for a turn with nothing to show, and one line's room while the core answers", () => {
    // Under a second there is no time to tell, and the core recorded nothing: no place at all.
    expect(renderLine({ ready: null }, 400)).toBe("");
    expect(renderLine("keeps no summaries", 400)).toBe("");
    expect(renderLine("keeps no summaries")).toBe("");
    // While the core answers, the line keeps its room, so the facts never push the conversation.
    expect(renderLine("answering", 400)).toMatch(/class="[^"]*answering[^"]*" aria-hidden="true"/u);
    // A time already on the line holds that room itself.
    expect(renderLine("answering", 12_400)).not.toMatch(/answering/u);
  });

  it("asks the core once per turn", async () => {
    const summarize = vi.fn<Summarize>().mockResolvedValue([summary]);
    const store = createTurnSummariesStore(summarize);
    store.getState().load("t1", { startedAtMs: 1 });
    store.getState().load("t1", { startedAtMs: 1 });
    await vi.waitFor(() =>
      expect(store.getState().entries.t1).toEqual({ state: "ready", summary }),
    );
    store.getState().load("t1", { startedAtMs: 1 });
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it("asks for a page's turns together, in start order, at most the core's limit per request", async () => {
    // Each turn's summary says when it started, so a summary that lands on another turn shows.
    const summaryOf = (startedAtMs: number): TurnSummary => ({
      ...summary,
      given: { ...summary.given, workstreamRevision: startedAtMs },
    });
    const summarize = vi.fn<Summarize>(async (windows) =>
      windows.map(({ startedAtMs }) => (startedAtMs === 7 ? null : summaryOf(startedAtMs))),
    );
    const store = createTurnSummariesStore(summarize);
    // A page of 25 turn lines asks while it renders, latest first, as the reversed list mounts.
    for (let startedAtMs = 25; startedAtMs >= 1; startedAtMs -= 1)
      store.getState().load(`t${startedAtMs}`, { startedAtMs, endedAtMs: startedAtMs + 1 });
    expect(summarize).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(Object.values(store.getState().entries).every((e) => e.state === "ready")).toBe(true),
    );
    expect(summarize.mock.calls.map(([windows]) => windows.map((w) => w.startedAtMs))).toEqual([
      Array.from({ length: 20 }, (_, index) => index + 1),
      [21, 22, 23, 24, 25],
    ]);
    expect(store.getState().entries.t3).toEqual({ state: "ready", summary: summaryOf(3) });
    expect(store.getState().entries.t7).toEqual({ state: "ready", summary: null });
    expect(store.getState().entries.t25).toEqual({ state: "ready", summary: summaryOf(25) });
  });

  it("gives each turn the core's answer at its own place in the request", async () => {
    const other: TurnSummary = { ...summary, cited: 0 };
    const run = vi.fn(async () => ({ turns: [summary, null, other] }));
    const summarize = turnSummarizer({ run } as unknown as ApplicationCommands, "wsp_1");
    const windows = [
      { startedAtMs: 1, endedAtMs: 2 },
      { startedAtMs: 3, endedAtMs: 4 },
      { startedAtMs: 5 },
    ];
    await expect(summarize(windows)).resolves.toEqual([summary, null, other]);
    expect(run).toHaveBeenCalledWith("turn.summary", { workspaceId: "wsp_1", turns: windows });
  });

  it("fails only the turns of the request that failed, after another request answered", async () => {
    let fail!: (failure: unknown) => void;
    const summarize = vi
      .fn<Summarize>()
      .mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
      .mockImplementation(async (windows) => windows.map(() => summary));
    const store = createTurnSummariesStore(summarize);
    for (let startedAtMs = 1; startedAtMs <= 21; startedAtMs += 1)
      store.getState().load(`t${startedAtMs}`, { startedAtMs });
    await vi.waitFor(() => expect(store.getState().entries.t21?.state).toBe("ready"));
    fail(new RequestFailure("application_unavailable"));
    await vi.waitFor(() =>
      expect(store.getState().entries.t1).toEqual({
        state: "failed",
        code: "application_unavailable",
      }),
    );
    expect(store.getState().entries.t20?.state).toBe("failed");
    expect(store.getState().entries.t21).toEqual({ state: "ready", summary });
  });

  it("keeps a failure's code and asks again only when the conversation reopens", async () => {
    const summarize = vi
      .fn<Summarize>()
      .mockRejectedValueOnce(new RequestFailure("application_unavailable"));
    summarize.mockResolvedValue([summary]);
    const store = createTurnSummariesStore(summarize);
    store.getState().load("t1", { startedAtMs: 1 });
    await vi.waitFor(() =>
      expect(store.getState().entries.t1).toEqual({
        state: "failed",
        code: "application_unavailable",
      }),
    );
    // A line that renders again does not ask a failing core again.
    store.getState().load("t1", { startedAtMs: 1 });
    expect(summarize).toHaveBeenCalledTimes(1);
    // A reopened conversation has a new store, which asks again.
    const reopened = createTurnSummariesStore(summarize);
    reopened.getState().load("t1", { startedAtMs: 1 });
    await vi.waitFor(() =>
      expect(reopened.getState().entries.t1).toEqual({ state: "ready", summary }),
    );
    expect(summarize).toHaveBeenCalledTimes(2);
  });

  it("says a change Lervo did not observe was not observed, never that nothing changed", () => {
    const unobserved: TurnSummary = {
      given: { documents: 0 },
      searched: { documents: 0, paths: [] },
      cited: 0,
      outcome: {
        repositoryChanged: false,
        completion: "not_checked",
        ending: "next_prompt",
        repositoryObservation: "unobserved",
      },
    };
    expect(render(unobserved)).toContain("Changes not observed");
    expect(render(unobserved, ["t1"])).toMatch(/>Files<\/dt><dd[^>]*>Not observed<\/dd>/u);
    // An observed turn without a change keeps its line and card quiet.
    const { repositoryObservation: _omitted, ...observed } = unobserved.outcome;
    expect(render({ ...unobserved, outcome: observed })).not.toContain("not observed");
    expect(render({ ...unobserved, outcome: observed }, ["t1"])).not.toContain(">Files<");
  });

  it("counts the rules Lervo gave, and says of how many when some did not fit", () => {
    const withRules = (prepared: number, omitted: number) =>
      render({ ...summary, given: { ...summary.given, ownerRules: { prepared, omitted } } }, [
        "t1",
      ]);
    expect(withRules(2, 0)).toContain(">Rules<");
    expect(withRules(2, 0)).toMatch(/>Rules<\/dt><dd[^>]*>2<\/dd>/u);
    expect(withRules(2, 12)).toContain("2 of 14");
    expect(withRules(0, 0)).not.toContain(">Rules<");
    expect(render(summary, ["t1"])).not.toContain(">Rules<");
    // Prepared, never applied: Lervo cannot observe the agent's use of a rule.
    expect(withRules(2, 12)).not.toMatch(/applied/iu);
  });
});
