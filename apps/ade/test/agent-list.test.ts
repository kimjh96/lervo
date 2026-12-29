import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import type { LineAgent } from "../src/features/conversation/model/working-line";
import { AgentList } from "../src/features/conversation/view/AgentList/AgentList";
import { everyMessage } from "./every-message";

const agent = (name: string, activity: string, more: Partial<LineAgent> = {}): LineAgent => ({
  agentId: `agt_${name}`,
  name,
  lead: name === "Yuna",
  state: "working",
  retrying: false,
  activity,
  startedAtMs: null,
  tasks: [],
  unconfirmed: false,
  waits: [],
  ...more,
});

const wait = (title: string, on: "time" | "landed", until: string) => ({
  itemId: `pli_${title}`,
  title,
  on,
  since: "2099-01-01T00:00:00.000Z",
  until,
});

const shown = (agents: LineAgent[]) => {
  const html = renderToStaticMarkup(
    createElement(
      IntlProvider,
      { locale: "en", timeZone: "UTC", messages: everyMessage },
      createElement(AgentList, { agents }),
    ),
  );
  const rows = [...html.matchAll(/<p [^>]*>(.*?)<\/p>/gu)].map((row) =>
    [...row[1]!.matchAll(/>([^<]+)</gu)].map((text) => text[1]!.replace(/\u202f/gu, " ")),
  );
  return { html, rows };
};

describe("the opened list of agents (pli_303c6d24, pli_c11f48b5)", () => {
  const monitor = {
    id: "m1",
    kind: "monitor" as const,
    description: "Watch the release",
    startedAtMs: Date.now() - 12 * 60_000,
  };
  const waiting = agent("Kian", "Waiting", {
    state: "waiting",
    waits: [
      wait("Count a day", "time", "2099-01-01T20:24:00.000Z"),
      wait("Land the fix", "landed", "2099-01-01T21:00:00.000Z"),
    ],
  });
  const { html, rows } = shown([
    waiting,
    agent("Yuna", "Working", { tasks: [monitor] }),
    agent("Haru", "Needs you", { state: "needsYou" }),
    agent("Eren", "Working", {
      tasks: [{ ...monitor, id: "o1", kind: "other", description: "Something new" }],
      unconfirmed: true,
    }),
  ]);

  it("shows who needs the owner, works, then waits, each over what it runs and waits for", () => {
    expect(rows.map((row) => row.filter((text) => text.length > 1))).toEqual([
      ["Haru", "Needs you"],
      ["Yuna", "Working"],
      ["Watch the release", "Monitor", "12m"],
      ["Eren", "Working", "May have ended"],
      // A kind the app does not know runs as any other.
      ["Something new", "Other", "12m"],
      ["Kian", "Waiting"],
      ["Count a day", "Until 8:24 PM"],
      ["Land the fix", "For a merge, until 9:00 PM"],
    ]);
  });

  it("rings who works and who needs the owner, and nobody who only waits", () => {
    const rings = [...html.matchAll(/data-tone="([^"]*)" data-shown="" role="img"/gu)];
    expect(rings.map((ring) => ring[1])).toEqual(["attention", "working", "working"]);
  });

  it("is a region named for a screen reader by what the agents do", () => {
    expect(html).toMatch(/^<div class="[^"]*" role="region" aria-label="Agents at work">/u);
    expect(shown([waiting]).html).toContain('aria-label="Agents waiting"');
  });
});
