// ADR-0919: which whole sections a start keeps, and what it says about the rest.
import { expect, it } from "vitest";

import {
  fitStartSections,
  startKnowledgeRoom,
  type StartSection,
} from "../src/session-start-sections.js";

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

it("gives up the epoch before knowledge", () => {
  const { omitted, text } = fitStartSections(
    [section("epoch", "epoch", 300), section("knowledge", "knowledge", 100)],
    290,
    "At /f.",
  );
  expect(omitted.map(({ name }) => name)).toEqual(["epoch"]);
  expect(text).toContain("k".repeat(100));
});

it("keeps knowledge that fills its room beside the longest notice, and counts long names", () => {
  const wheres = ["At /f.", `Read them in /${"p".repeat(200)} when you need them.`];
  const room = startKnowledgeRoom(4_000, wheres);
  // Names of 499 to 501 characters: listed up to 500, counted beyond.
  for (const [characters, listed] of [
    [499, true],
    [500, true],
    [501, false],
  ] as const) {
    const name = "n".repeat(characters);
    const { omitted, text } = fitStartSections(
      [section("knowledge", "knowledge", room), section("guide", name, 4_000)],
      4_000,
      wheres[1]!,
    );
    expect(omitted.map((left) => left.name)).toEqual([name]);
    expect(text).toContain("k".repeat(room));
    expect(text.length).toBeLessThanOrEqual(4_000);
    expect(text.includes(name)).toBe(listed);
    expect(text.includes(": 1 sections. ")).toBe(!listed);
  }
});
