// ADR-0919: which whole sections a start keeps, and what it says about the rest.
import { expect, it } from "vitest";

import { fitStartSections, type StartSection } from "../src/session-start-sections.js";

const section = (kind: StartSection["kind"], name: string, characters: number): StartSection => ({
  kind,
  name,
  text: name[0]!.repeat(characters),
});
const sections = [
  section("left_off", "left", 100),
  section("knowledge", "knowledge", 100),
  section("team", "team", 100),
  section("guide", "short", 100),
  section("guide", "wide", 300),
];

it("keeps every section, in order and with no notice, while they fit exactly", () => {
  const whole = sections.map(({ text }) => text).join("\n\n");
  expect(fitStartSections(sections, whole.length, "At /f.")).toEqual({ text: whole, omitted: [] });
});

it("leaves out whole sections from the kind given up first, the last of a kind first", () => {
  const one = fitStartSections(sections, 700, "At /f.");
  expect(one.omitted.map(({ name }) => name)).toEqual(["wide"]);
  expect(one.text.length).toBeLessThanOrEqual(700);
  expect(one.text.endsWith("only up to 700 characters: wide. At /f.")).toBe(true);
  const more = fitStartSections(sections, 400, "At /f.");
  // Named in reading order, and the notice itself counts toward the limit.
  expect(more.omitted.map(({ name }) => name)).toEqual(["team", "short", "wide"]);
  expect(more.text.length).toBeLessThanOrEqual(400);
  expect(more.text).toContain("l".repeat(100));
  expect(more.text).toContain("k".repeat(100));
});

it("gives up knowledge last", () => {
  const { omitted, text } = fitStartSections(sections, 290, "At /f.");
  expect(omitted.map(({ name }) => name)).toEqual(["left", "team", "short", "wide"]);
  expect(text).toContain("k".repeat(100));
});
