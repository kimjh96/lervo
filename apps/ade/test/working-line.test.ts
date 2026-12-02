import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  type LineAgent,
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

/** A shape as text, as the line reads it: the wide form, or the narrow one. */
function read(shape: LineShape | null, form: "wide" | "narrow" = "wide"): string {
  if (shape === null) return "";
  const named = (agents: readonly LineAgent[]) =>
    agents.map((each) => `${each.name} · ${each.activity}`).join(", ");
  if (shape.kind === "alone") return shape.agent.activity;
  if (shape.kind === "named") return named(shape.agents);
  const counts = form === "wide" ? shape : shape.narrow;
  const groups = counts.groups.map((group) => `${group.count} ${group.group}`);
  if (counts.other > 0) groups.push(`${counts.other} other`);
  const chip = `[${shape.chip.waiting ? "!" : ""}${shape.chip.agents.length}]`;
  return [shape.named.length > 0 ? named(shape.named) : null, chip, groups.join(" · ") || null]
    .filter((part) => part !== null)
    .join(" ");
}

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
    expect(read(lineShapeOf([yuna]))).toBe("Thinking");
    expect(lineShapeOf([])).toBeNull();
  });

  it("names everyone while three or fewer work", () => {
    expect(read(lineShapeOf(eight.slice(0, 3)))).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10), Eren · Read",
    );
  });

  it("names those standing forward and counts the rest by state, three states at most", () => {
    expect(read(lineShapeOf(eight.slice(0, 5)))).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Read · 1 Writing · 1 Thinking",
    );
    expect(read(lineShapeOf(eight))).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10) [6] 2 Writing · 2 Thinking · 1 Read · 1 other",
    );
  });

  it("stands an agent waiting on the owner forward, and keeps its wait in sight in the chip", () => {
    expect(read(lineShapeOf([...eight, orin]))).toBe(
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Writing · 2 Thinking · 1 Read · 1 other",
    );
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
    // Past three standing forward, the rest fold into the chip, which shows the amber dot.
    const waits = ["Ciel", "Dara", "Eli"].map((name) =>
      agent(name, "Needs you", { needsYou: true }),
    );
    expect(read(lineShapeOf([yuna, ...waits, ...eight.slice(3)]))).toBe(
      "Yuna · Thinking, Ciel · Needs you, Dara · Needs you [!6] 2 Writing · 2 Thinking · 1 Waiting",
    );
  });

  it("counts only the largest state on a narrow line, by the same count at any width", () => {
    const shape = lineShapeOf([...eight, orin]);
    expect(read(shape, "narrow")).toBe(
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Writing · 4 other",
    );
    // The same agents give the same line however long their words are.
    expect(lineShapeOf([...eight, orin])).toEqual(shape);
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

  it("opens the list above the line, out of the flow, and narrows by the row's width", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/features/conversation/view/WorkingAgents.module.css"),
      "utf8",
    );
    const above = /\.above \{([^}]*)\}/u.exec(css)?.[1] ?? "";
    expect(above).toContain("position: absolute;");
    expect(above).toContain("inset-block-end: calc(100% + var(--space-8));");
    // The row never wraps, so it keeps one line's height at any count.
    const row =
      /\.row \{([^}]*)\}/u.exec(css.replace(/\.row \{\s*position: relative;\s*\}/u, ""))?.[1] ?? "";
    expect(row).toContain("white-space: nowrap;");
    expect(row).toContain("overflow: hidden;");
    // The narrow form follows the row's own width, not a measurement.
    expect(css).toContain("container-type: inline-size;");
    expect(css).toMatch(/@container \(max-width: [^)]+\) \{\s*\.wide \{\s*display: none;/u);
  });
});
