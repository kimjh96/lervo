import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  backgroundFormAt,
  type LineAgent,
  type LineForm,
  type LineShape,
  lineShapeOf,
  orderedAgents,
  turnStartedAt,
} from "../src/features/conversation/model/working-line";

const agent = (
  name: string | null,
  group: string,
  extra: Partial<Pick<LineAgent, "lead" | "needsYou" | "retrying">> = {},
): LineAgent => ({
  agentId: `agt_${name ?? "x"}`,
  name,
  lead: extra.lead ?? false,
  needsYou: extra.needsYou ?? false,
  retrying: extra.retrying ?? false,
  activity: extra.needsYou ? "Needs you" : group,
  group: extra.needsYou ? "Needs you" : group,
  startedAtMs: null,
});

/** A form as text, as the line reads it. */
function readForm(form: LineForm | undefined): string {
  if (form === undefined) return "";
  if (form.alone === true) return form.named[0]?.activity ?? "";
  const named = form.named.map((each) => `${each.name} · ${each.activity}`).join(", ");
  if (form.chip === null) return named;
  const groups = form.groups.map((group) => `${group.count} ${group.group}`);
  if (form.other > 0) groups.push(`${form.other} other`);
  const more = form.groups.length === 0 ? " more" : "";
  const chip = `[${form.chip.waiting ? "!" : ""}${form.chip.agents.length}${more}]`;
  return [named || null, chip, groups.join(" · ") || null]
    .filter((part) => part !== null)
    .join(" ");
}

/** A shape's three forms, full, mid, and compact, as text. */
const formsOf = (shape: LineShape | null): string[] =>
  shape === null ? [] : [readForm(shape.full), readForm(shape.mid), readForm(shape.compact)];

/** The full form, as the widest line reads it. */
const read = (shape: LineShape | null): string => formsOf(shape)[0] ?? "";

// The eight agents of Mira's mockup, in the order their turns started, Yuna leading.
const yuna = agent("Yuna", "Thinking", { lead: true });
const eight = [
  yuna,
  agent("Eren", "Read"),
  { ...agent("Juno", "Retrying", { retrying: true }), activity: "Retrying (2/10)" },
  agent("Noel", "Writing"),
  agent("Sena", "Thinking"),
  agent("Haru", "Thinking"),
  agent("Bora", "Writing"),
  agent("Mira", "Waiting"),
];
const orin = agent("Orin", "Needs you", { needsYou: true });

describe("the working line with many agents (option B, owner, 2026-12-02)", () => {
  it("reads a lead at work alone as its state alone, as before", () => {
    expect(formsOf(lineShapeOf([yuna]))).toEqual(["Thinking", "Thinking", "Thinking"]);
    expect(lineShapeOf([])).toBeNull();
  });

  it("names everyone while three or fewer work, two in the compact form", () => {
    expect(formsOf(lineShapeOf(eight.slice(0, 2)))).toEqual([
      "Yuna · Thinking, Eren · Read",
      "Yuna · Thinking, Eren · Read",
      "Yuna · Thinking, Eren · Read",
    ]);
    expect(formsOf(lineShapeOf(eight.slice(0, 3)))).toEqual([
      "Yuna · Thinking, Juno · Retrying (2/10), Eren · Read",
      "Yuna · Thinking, Juno · Retrying (2/10), Eren · Read",
      "Yuna · Thinking [2 more]",
    ]);
  });

  it("counts the chip by state in Mira's b2 forms, ties in the order states first appear", () => {
    expect(formsOf(lineShapeOf(eight.slice(0, 5)))).toEqual([
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Thinking · 1 Read · 1 Writing",
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Thinking · 2 other",
      "Yuna · Thinking [4 more]",
    ]);
    // Past three states, the full form shows the two largest and counts the rest as other.
    expect(formsOf(lineShapeOf(eight))).toEqual([
      "Yuna · Thinking, Juno · Retrying (2/10) [6] 2 Thinking · 2 Writing · 2 other",
      "Yuna · Thinking, Juno · Retrying (2/10) [6] 2 Thinking · 4 other",
      "Yuna · Thinking [7 more]",
    ]);
  });

  it("stands an agent waiting on the owner forward, and keeps the amber dot once folded", () => {
    expect(formsOf(lineShapeOf([...eight, orin]))).toEqual([
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Thinking · 2 Writing · 2 other",
      "Yuna · Thinking, Orin · Needs you [7] 2 Thinking · 5 other",
      "Yuna · Thinking [!8 more]",
    ]);
    expect(orderedAgents([...eight, orin]).map((each) => each.name)).toEqual([
      "Yuna",
      "Orin",
      "Juno",
      "Eren",
      "Noel",
      "Sena",
      "Haru",
      "Bora",
      "Mira",
    ]);
  });

  it("never counts a chip that holds only agents waiting on the owner", () => {
    const waiting = ["Iris", "Kai", "Lea", "Max"].map((name) =>
      agent(name, "Needs you", { needsYou: true }),
    );
    expect(read(lineShapeOf([yuna, ...waiting]))).toBe(
      "Yuna · Thinking, Iris · Needs you, Kai · Needs you [!2 more]",
    );
  });

  it("shrinks the background part with the line: kinds, then two names, then a count", () => {
    expect(["full", "mid", "compact"].map((width) => backgroundFormAt(width as "full", 2))).toEqual(
      ["full", "names", "count"],
    );
    expect(backgroundFormAt("mid", 3)).toBe("count");
    // Work in the background shows alone while no agent is on the line.
    expect(formsOf(lineShapeOf([], true))).toEqual(["", "", ""]);
  });

  it("leaves off the agents the shown team does not name", () => {
    const unnamed = agent(null, "Thinking");
    expect(read(lineShapeOf([yuna, unnamed]))).toBe("Thinking");
    expect(read(lineShapeOf([agent(null, "Thinking", { lead: true }), eight[1]!]))).toBe(
      "Eren · Read",
    );
  });

  it("times each agent from the message that started its turn", () => {
    expect(
      turnStartedAt([
        { kind: "user_message", createdAtMs: 1 },
        { kind: "agent_message", createdAtMs: 2 },
        { kind: "peer_message", createdAtMs: 3 },
        { kind: "tool_activity", createdAtMs: 4 },
      ]),
    ).toBe(3);
    expect(turnStartedAt([{ kind: "agent_message", createdAtMs: 2 }])).toBeNull();
  });

  it("opens the list above the line, out of the flow, on a row that never wraps", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/features/conversation/view/WorkingAgents.module.css"),
      "utf8",
    );
    const above = /\.above \{([^}]*)\}/u.exec(css)?.[1] ?? "";
    expect(above).toContain("position: absolute;");
    expect(above).toContain("inset-block-end: calc(100% + var(--space-8));");
    // The backstop: one line that hides what overflows, and labels that end in an ellipsis.
    const row =
      /\.row \{([^}]*)\}/u.exec(css.replace(/\.row \{\s*position: relative;\s*\}/u, ""))?.[1] ?? "";
    expect(row).toContain("white-space: nowrap;");
    expect(row).toContain("overflow: hidden;");
    expect(css).toMatch(/\.works,\s*\.waits,\s*\.groups \{[^}]*text-overflow: ellipsis;/u);
  });

  it("shows one form by the line's own width, at 600 and 440 px", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/features/conversation/view/WorkingAgents.module.css"),
      "utf8",
    );
    expect(css).toContain("container-type: inline-size;");
    expect(css).toContain('@container (width >= 600px) {\n  .form[data-width="full"]');
    expect(css).toContain('@container (440px <= width < 600px) {\n  .form[data-width="mid"]');
    expect(css).toContain('@container (width < 440px) {\n  .form[data-width="compact"]');
  });
});
