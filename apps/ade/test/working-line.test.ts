import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createIntl, IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import {
  fittedStage,
  heldStage,
  listCloses,
  nextFit,
} from "../src/features/conversation/model/line-fit";
import { chipName } from "../src/features/conversation/view/messages";
import { commasOf } from "../src/features/conversation/view/NamedAgents";
import { WorkingAgents } from "../src/features/conversation/view/WorkingAgents";
import { everyMessage } from "./every-message";
import {
  announcedAgents,
  lineDot,
  lineWorks,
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

/** Every stage of a shape, fullest first, as text. */
const stagesOf = (shape: LineShape | null): string[] =>
  shape === null
    ? []
    : shape.stages.map((stage) =>
        stage.background === null
          ? readForm(stage.form)
          : `${readForm(stage.form)} + ${stage.background}`,
      );

/** The fullest stage, as the widest line reads it. */
const read = (shape: LineShape | null): string => stagesOf(shape)[0] ?? "";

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
    expect(stagesOf(lineShapeOf([yuna]))).toEqual(["Thinking"]);
    expect(lineShapeOf([])).toBeNull();
  });

  it("names the lead while work in the background shows, since several agents then work (Yuna, 2026-12-03)", () => {
    expect(stagesOf(lineShapeOf([yuna], true))).toEqual([
      "Yuna · Thinking + full",
      "Yuna · Thinking + names",
      "Yuna · Thinking + count",
    ]);
    // A lead the shown team does not name still reads its state alone.
    expect(stagesOf(lineShapeOf([agent(null, "Thinking", { lead: true })], true))[0]).toBe(
      "Thinking + full",
    );
  });

  it("names everyone while three or fewer work and fit", () => {
    expect(read(lineShapeOf(eight.slice(0, 3)))).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10), Eren · Read",
    );
  });

  it("names those standing forward and counts the rest by state past three, ties in line order", () => {
    expect(read(lineShapeOf(eight.slice(0, 5)))).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Thinking · 1 Read · 1 Writing",
    );
    expect(read(lineShapeOf(eight))).toBe(
      "Yuna · Thinking, Juno · Retrying (2/10) [6] 2 Thinking · 2 Writing · 1 Read · 1 Waiting",
    );
  });

  it("stands an agent waiting on the owner forward, in amber words", () => {
    expect(read(lineShapeOf([...eight, orin]))).toBe(
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Thinking · 2 Writing · 1 Read · 1 Waiting",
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
  });

  it("folds in Mira's order: small states, then the states, then retries, then the owner's waits", () => {
    expect(stagesOf(lineShapeOf([...eight, orin]))).toEqual([
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Thinking · 2 Writing · 1 Read · 1 Waiting",
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Thinking · 2 Writing · 1 Read · 1 other",
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6] 2 Thinking · 2 Writing · 2 other",
      // "2 Writing · 4 other" would explain less than half of the chip, so the states give way.
      "Yuna · Thinking, Orin · Needs you, Juno · Retrying (2/10) [6 more]",
      "Yuna · Thinking, Orin · Needs you [7] 2 Thinking · 2 Writing · 1 Retrying · 1 Read · 1 Waiting",
      "Yuna · Thinking, Orin · Needs you [7] 2 Thinking · 2 Writing · 1 Retrying · 1 Read · 1 other",
      "Yuna · Thinking, Orin · Needs you [7] 2 Thinking · 2 Writing · 1 Retrying · 2 other",
      "Yuna · Thinking, Orin · Needs you [7] 2 Thinking · 2 Writing · 3 other",
      "Yuna · Thinking, Orin · Needs you [7 more]",
      // A chip that holds Orin keeps the amber dot, and the lead never folds.
      "Yuna · Thinking [!8] 2 Thinking · 2 Writing · 1 Retrying · 1 Read · 1 Waiting",
      "Yuna · Thinking [!8] 2 Thinking · 2 Writing · 1 Retrying · 1 Read · 1 other",
      "Yuna · Thinking [!8] 2 Thinking · 2 Writing · 1 Retrying · 2 other",
      "Yuna · Thinking [!8] 2 Thinking · 2 Writing · 3 other",
      "Yuna · Thinking [!8 more]",
    ]);
  });

  it("shrinks the background part first, and keeps it as a count after", () => {
    const stages = stagesOf(lineShapeOf(eight.slice(0, 5), true));
    expect(stages.slice(0, 4)).toEqual([
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Thinking · 1 Read · 1 Writing + full",
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Thinking · 1 Read · 1 Writing + names",
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Thinking · 1 Read · 1 Writing + count",
      "Yuna · Thinking, Juno · Retrying (2/10) [3] 1 Thinking · 1 Read · 1 other + count",
    ]);
    // Work in the background shows alone while no agent is on the line.
    expect(stagesOf(lineShapeOf([], true))).toEqual([" + full", " + names", " + count"]);
  });

  it("shows the first stage that fits, and steps back only with 24 px to spare", () => {
    const widths = [700, 600, 500, 400];
    expect(fittedStage(widths, 720, null)).toBe(0);
    expect(fittedStage(widths, 650, null)).toBe(1);
    expect(fittedStage(widths, 300, null)).toBe(3);
    // Narrowing shows the next stage at once.
    expect(fittedStage(widths, 590, 1)).toBe(2);
    // Widening by less than 24 px keeps the stage shown; past it, the fuller stage returns.
    expect(fittedStage(widths, 610, 2)).toBe(2);
    expect(fittedStage(widths, 624, 2)).toBe(1);
  });

  it("keeps the stage and the opened list while new words wait to be measured (Bora, #944)", () => {
    // Three agents: the fullest stage names everyone, so it has no chip; the others have one.
    const shapes = lineShapeOf(eight.slice(0, 3))!.stages;
    expect(shapes[0]?.form.chip).toBeNull();
    const widths = shapes.map((_, index) => 700 - index * 100);
    const folded = nextFit({ key: "", stages: 0, index: 0 }, "before", widths, 605);
    expect(folded.index).toBe(1);
    const held = heldStage(folded, shapes.length);
    expect(shapes[held]?.form.chip).not.toBeNull();
    expect(listCloses(false, false)).toBe(false);
    // A measurement that finds room for everyone closes it.
    const wide = nextFit(folded, "after", widths, 900);
    expect(shapes[wide.index]?.form.chip).toBeNull();
    expect(listCloses(wide.key === "after", false)).toBe(true);
  });

  it("keeps the 24 px to spare when an activity changes the words", () => {
    const widths = [700, 600, 500, 400];
    const last = { key: "before", stages: 4, index: 2 };
    expect(nextFit(last, "after", widths, 605).index).toBe(2);
    expect(nextFit(last, "after", widths, 624).index).toBe(1);
  });

  it("names the chip by its visible words, then how many in it wait on the owner", () => {
    const intl = createIntl({ locale: "en", messages: everyMessage });
    const chip = (agents: readonly LineAgent[]) => ({ agents, waiting: agents.includes(orin) });
    expect(chipName(intl, chip(eight.slice(2)), true)).toBe("6 more, show every agent");
    expect(chipName(intl, chip([...eight.slice(1), orin]), true)).toBe(
      "8 more, 1 needs you, show every agent",
    );
    expect(chipName(intl, chip(eight.slice(2)), false)).toBe("6, show every agent");
  });

  it("says someone works only while an agent on the line does (Mira, #960)", () => {
    const waitingLead = { ...yuna, needsYou: true };
    expect(lineWorks([])).toBe(false);
    expect(lineWorks([waitingLead])).toBe(false);
    expect(lineWorks([waitingLead, orin])).toBe(false);
    expect(lineWorks([waitingLead, eight[1]!])).toBe(true);
    // A lead the team does not name yet still shows its state; another agent does not.
    expect(lineWorks([agent(null, "Thinking", { lead: true })])).toBe(true);
    expect(lineWorks([agent(null, "Thinking")])).toBe(false);
  });

  it("draws one dot for the whole line: working, faint for background only, none for waiting", () => {
    const waitingLead = { ...yuna, needsYou: true };
    // A turn runs: the working dot, whether or not work runs in the background too.
    expect(lineDot([eight[1]!], false)).toBe("working");
    expect(lineDot([eight[1]!], true)).toBe("working");
    // Only work in the background: the same dot at its faintest.
    expect(lineDot([], true)).toBe("background");
    expect(lineDot([waitingLead], true)).toBe("background");
    // Only someone waiting on the owner, or nothing: no working dot; the amber dot keeps its place.
    expect(lineDot([waitingLead], false)).toBeNull();
    expect(lineDot([waitingLead, orin], false)).toBeNull();
    expect(lineDot([], false)).toBeNull();
  });

  it("reads the line aloud again only when who is on it changes, not at a retry", () => {
    const names = (agents: readonly LineAgent[]) =>
      announcedAgents(agents).map((each) => each.name);
    const retried = eight.map((each) =>
      each.name === "Mira" ? { ...each, retrying: true } : each,
    );
    expect(orderedAgents(retried).map((each) => each.name)).not.toEqual(
      orderedAgents(eight).map((each) => each.name),
    );
    expect(names(retried)).toEqual(names(eight));
    expect(names([...eight, orin])).not.toEqual(names(eight));
    expect(names([agent(null, "Thinking", { lead: true })])).toEqual([]);
  });

  it("picks a fuller stage again once it has room, from the stage a narrow line showed", () => {
    const widths = [700, 600, 500, 400];
    // Narrowed to 344 px, the line shows its last stage.
    const folded = fittedStage(widths, 344, null);
    expect(folded).toBe(3);
    // Widened to 724 px, it steps back to the fullest stage, with 24 px to spare.
    expect(fittedStage(widths, 724, folded)).toBe(0);
    // Widened only to 520 px, short of 24 px to spare for the 500 px stage, it holds; at 524 it steps.
    expect(fittedStage(widths, 520, folded)).toBe(3);
    expect(fittedStage(widths, 524, folded)).toBe(2);
  });

  it("leaves off the agents the shown team does not name", () => {
    const unnamed = agent(null, "Thinking");
    expect(read(lineShapeOf([yuna, unnamed]))).toBe("Thinking");
    expect(read(lineShapeOf([agent(null, "Thinking", { lead: true }), eight[1]!]))).toBe(
      "Eren · Read",
    );
  });

  it("keeps 8 px on both sides of the dot before the background part", () => {
    const css = readFileSync(
      join(import.meta.dirname, "../src/features/conversation/view/BackgroundWork.module.css"),
      "utf8",
    );
    expect(/\.separator \{([^}]*)\}/u.exec(css)?.[1]).toContain("margin-inline: var(--space-8);");
    // A gap beside it would add to the room on one side alone.
    expect(/\.part \{([^}]*)\}/u.exec(css)?.[1]).not.toContain("gap:");
  });

  it("draws no empty box of state counts after a chip that reads N more", () => {
    const shape = lineShapeOf(eight)!;
    const markup = renderToStaticMarkup(
      createElement(
        IntlProvider,
        { locale: "en", messages: everyMessage },
        createElement(WorkingAgents, { shape, agents: eight, background: null }),
      ),
    );
    // Every stage is laid out to measure, so both kinds of chip are in the markup.
    expect(markup).toContain("6 more");
    expect(markup).toContain("2</b> Thinking");
    expect(markup).not.toMatch(/<span class="[^"]*groups[^"]*"><\/span>/u);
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

  it("opens the list above the line in the shared glass popover, on a row that never wraps", () => {
    const view = join(import.meta.dirname, "../src/features/conversation/view");
    const css = readFileSync(join(view, "WorkingAgents.module.css"), "utf8");
    const source = readFileSync(join(view, "WorkingAgents.tsx"), "utf8");
    // The window's body draws the lists, so the line's fading layers never take their blur.
    expect(source).toContain('{ side: "above", gap: sizes.space["8"], withinOpener: true }');
    expect(source.match(/<Popover popover=/gu)).toHaveLength(2);
    // The lists hold only their contents; the glass is the popover's alone.
    for (const sheet of [css, readFileSync(join(view, "BackgroundWork.module.css"), "utf8")]) {
      const list = /\.list \{([^}]*)\}/u.exec(sheet)?.[1] ?? "";
      expect(list).toContain("overflow: auto;");
      expect(list).not.toMatch(/background|box-shadow|backdrop-filter/u);
    }
    expect(css).not.toContain(".above");
    // The backstop: one line that hides what overflows, so a late measurement never grows it.
    const row =
      /\.row \{([^}]*)\}/u.exec(css.replace(/\.row \{\s*position: relative;\s*\}/u, ""))?.[1] ?? "";
    expect(row).toContain("white-space: nowrap;");
    expect(row).toContain("overflow: hidden;");
    // The row fills the line: a row as wide as what it shows would never unfold (Bora, #944).
    expect(row).toContain("display: flex;");
    expect(row).not.toMatch(/(?:^|[\s;])(?:max-|inline-)?(?:width|size):|float:/u);
  });
});

describe("the commas of the working line's names (ADE motion, rule 6)", () => {
  const entries = (...leaving: boolean[]) => leaving.map((each) => ({ leaving: each }));
  /** Each entry as its commas and a dot: ",." holds one before, ".," one after. */
  const read = (...leaving: boolean[]) =>
    commasOf(entries(...leaving))
      .map((commas) => `${commas.before ? "," : ""}.${commas.after ? "," : ""}`)
      .join(" ");

  it("gives every name that stays after the first the comma before it", () => {
    expect(read(false, false, false)).toBe(". ,. ,.");
  });

  it("lets the last name take the comma before it, and keeps one comma between the others", () => {
    expect(read(false, false, true)).toBe(". ,. ,.");
  });

  it("lets a middle name take the comma after it, and keeps the one before it on the name before", () => {
    expect(read(false, true, false)).toBe("., ., .");
  });

  it("lets the first name take the comma after it, which the next name gives up", () => {
    expect(read(true, false, false)).toBe("., . ,.");
  });

  it("gives one comma to each leaving name, and one between each two that stay", () => {
    expect(read(true)).toBe(".");
    expect(read(true, true, false)).toBe("., ., .");
    expect(read(false, false, true, false)).toBe(". ,., ., .");
  });
});
