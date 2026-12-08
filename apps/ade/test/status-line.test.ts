// The status line above the reply card (Lervo ADE rooms, "The working line"; owner, 2026-12-06):
// what it says, how its clauses change, and the glass list it opens.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";
import { motion } from "@lervo/design-tokens";

import { backgroundLineOf } from "../src/features/conversation/model/background-line";
import {
  type LineContent,
  lineContentOf,
  type LinePause,
} from "../src/features/conversation/model/line-content";
import type { LineAgent } from "../src/features/conversation/model/working-line";
import {
  bringsBack,
  going,
  moveMsOf,
  outOf,
  same,
  separatorsOf,
  unseenAfterOf,
} from "../src/features/conversation/view/clause-change";
import { linePause, lineWords } from "../src/features/conversation/view/messages";
import { everyMessage } from "./every-message";

const intl = createIntl({ locale: "en", messages: everyMessage });
const words = lineWords(intl);

const agent = (
  name: string | null,
  activity: string,
  extra: Partial<Pick<LineAgent, "lead" | "needsYou" | "retrying">> = {},
): LineAgent => ({
  agentId: `agt_${name ?? "x"}`,
  name,
  lead: extra.lead ?? false,
  needsYou: extra.needsYou ?? false,
  retrying: extra.retrying ?? false,
  activity: extra.needsYou === true ? "Needs you" : activity,
  startedAtMs: null,
});

const yuna = agent("Yuna", "Thinking", { lead: true });
const haru = agent("Haru", "Read is running");
const sena = agent("Sena", "Writing a reply");
const noel = agent("Noel", "Thinking");
const juno = agent("Juno", "Retrying (2/10)", { retrying: true });
const orin = agent("Orin", "", { needsYou: true });
const bora = agent("Bora", "", { needsYou: true });

const background = (...names: string[]) =>
  backgroundLineOf(
    names.map((name) => ({
      agentId: `agt_${name}`,
      name,
      working: false,
      background: { tasks: [{ id: `t_${name}`, kind: "command", description: "pnpm test" }] },
    })),
  );

const contentOf = (
  agents: readonly LineAgent[],
  left: ReturnType<typeof background> = null,
  pause: LinePause | null = null,
) => lineContentOf(agents, left, pause, words);

/** Each form of the sentence as it reads, fullest first. */
const read = (content: LineContent | null): string[] =>
  content?.forms.map((form) => form.map((part) => part.text).join(", ")) ?? [];

describe("what the status line says", () => {
  it("names one agent at work alone beside its activity, since no mark says who (owner, 2026-12-07)", () => {
    const content = contentOf([yuna]);
    expect(read(content)[0]).toBe("Yuna · Thinking");
    expect(content?.opens).toBe(false);
    expect(content?.tone).toBe("working");
  });

  it("reads the lead with no name yet as its activity alone, as while the workspace is created", () => {
    const content = contentOf([agent(null, "Creating the workspace", { lead: true })]);
    expect(read(content)).toEqual(["Creating the workspace"]);
    expect(content?.tone).toBe("working");
  });

  it("names two or more at work and says they work, never each one's activity", () => {
    const content = contentOf([yuna, haru]);
    expect(read(content)).toEqual(["Yuna and Haru · Working", "2 working"]);
    expect(content?.opens).toBe(true);
    // Past three names, the list ends in how many more.
    expect(read(contentOf([yuna, haru, sena, noel]))[0]).toBe("Yuna, Haru, and 2 more · Working");
  });

  it("runs its clauses in a fixed order: needs you, retrying, working, then background", () => {
    const content = contentOf([yuna, haru, juno, orin], background("Mira"));
    expect(content?.forms[0]?.map((part) => part.key)).toEqual([
      "needs",
      "retry:agt_Juno",
      "work",
      "background",
    ]);
    expect(read(content)[0]).toBe(
      "Orin · Needs you, Juno · Retrying (2/10), Yuna and Haru · Working, Mira · In background",
    );
    expect(content?.tone).toBe("working");
  });

  it("shortens the background first, then who works, who needs the owner, and retries", () => {
    const content = contentOf([yuna, haru, juno, orin, bora], background("Mira", "Kian"));
    expect(read(content)).toEqual([
      "Orin and Bora · Need you, Juno · Retrying (2/10), Yuna and Haru · Working, Mira and Kian · In background",
      "Orin and Bora · Need you, Juno · Retrying (2/10), Yuna and Haru · Working, 2 in background",
      "Orin and Bora · Need you, Juno · Retrying (2/10), 2 working, 2 in background",
      "2 need you, Juno · Retrying (2/10), 2 working, 2 in background",
      "2 need you, Juno · Retrying, 2 working, 2 in background",
    ]);
  });

  it("keeps a clause's key while its words change, so only that clause changes", () => {
    const before = contentOf([yuna, haru]);
    const after = contentOf([yuna, haru, sena]);
    expect(before?.forms[0]?.map((part) => part.key)).toEqual(["work"]);
    expect(after?.forms[0]?.map((part) => part.key)).toEqual(["work"]);
    // The lead's activity changing while it works alone keeps the same clause too.
    expect(contentOf([{ ...yuna, activity: "Read is running" }])?.forms[0]?.[0]?.key).toBe("work");
  });

  it("names the lead beside work in the background, since several then work", () => {
    expect(read(contentOf([yuna], background("Haru")))[0]).toBe(
      "Yuna · Thinking, Haru · In background",
    );
    // Work in the background alone opens the list too, with the faint, still dot.
    const left = contentOf([], background("Haru"));
    expect(read(left)).toEqual(["Haru · In background"]);
    expect(left?.tone).toBe("background");
    expect(left?.opens).toBe(true);
  });

  it("turns amber while someone waits on the owner and nobody works", () => {
    const content = contentOf([{ ...yuna, needsYou: true, activity: "Needs you" }, orin]);
    expect(content?.tone).toBe("attention");
    expect(read(content)[0]).toBe("Yuna and Orin · Need you");
  });

  it("names who needs the owner beside the one at work, and works while anyone works", () => {
    const content = contentOf([haru, orin]);
    expect(read(content)[0]).toBe("Orin · Needs you, Haru · Read is running");
    expect(content?.tone).toBe("working");
    expect(content?.opens).toBe(true);
  });

  it("reads a lead with no name yet that needs the owner as needing, in amber", () => {
    // While the workspace is created, the lead has no name; its need still reads as one (Orin, Q11).
    const content = contentOf([agent(null, "", { lead: true, needsYou: true })]);
    expect(content?.tone).toBe("attention");
    expect(content?.forms[0]?.[0]?.kind).toBe("needs");
  });

  it("keeps one who needs the owner by name in the short form, never as a count of one", () => {
    // Only two or more who need the owner shorten to a count (Orin, Q11).
    const content = contentOf([haru, sena, orin], background("Mira", "Kian"));
    expect(read(content).at(-1)).toBe("Orin · Needs you, 2 working, 2 in background");
  });

  it("names one who needs the owner while retrying in the needs clause alone", () => {
    // Needing the owner comes first; the same agent is not also a retry (Orin, Q12).
    const both = agent("Juno", "Needs you", { needsYou: true, retrying: true });
    const content = contentOf([haru, both]);
    expect(content?.forms[0]?.map((part) => part.key)).toEqual(["needs", "work"]);
    expect(read(content)[0]).toBe("Juno · Needs you, Haru · Read is running");
  });

  it("leaves off the agents the shown team does not name", () => {
    expect(read(contentOf([yuna, agent(null, "Thinking")]))[0]).toBe("Yuna · Thinking");
  });

  it("says a stopped loop while nothing else is on it, and its short words where those do not fit", () => {
    const loop = linePause(intl, { decider: "Yuna" });
    expect(loop.short).toBe("Stopped in a loop · reply to resume");
    expect(read(contentOf([], null, loop))).toEqual([loop.full, loop.short]);
    // A stopped loop waits on the owner's reply: the dot stands still in amber.
    expect(contentOf([], null, loop)?.tone).toBe("attention");
    expect(read(contentOf([], null, linePause(intl, { decider: null })))).toEqual([
      "Agents stopped · Reply to start again",
      "Stopped · reply to start again",
    ]);
    expect(contentOf([], null, null)).toBeNull();
    // Words that are already short have no second form (Orin, Q10).
    expect(read(contentOf([], null, { full: "Stopped", short: "Stopped" }))).toEqual(["Stopped"]);
  });
});

describe("how the sentence changes", () => {
  const item = (key: string, text: string, comma: boolean) => ({
    key,
    kind: "work" as const,
    text,
    comma,
  });

  it("keeps a clause that stays as it was, so it never fades", () => {
    const old = [item("needs", "Orin · Needs you", false), item("work", "Yuna · Thinking", true)];
    const next = [item("needs", "Orin · Needs you", false), item("work", "Yuna · Read", true)];
    expect(going(old, next).map((clause) => [clause.key, clause.fate])).toEqual([
      ["needs", "stays"],
      ["work", "changes"],
    ]);
  });

  it("keeps a clause that leaves after the clause it followed, and opens one that arrives empty", () => {
    const old = [
      item("needs", "Orin · Needs you", false),
      item("work", "Yuna · Thinking", true),
      item("background", "Mira · In background", true),
    ];
    const next = [
      item("retry", "Juno · Retrying", false),
      item("background", "Mira · In background", true),
    ];
    expect(going(old, next).map((clause) => [clause.key, clause.fate, clause.shown?.text])).toEqual(
      [
        ["needs", "leaves", "Orin · Needs you"],
        ["work", "leaves", "Yuna · Thinking"],
        ["retry", "arrives", undefined],
        ["background", "stays", "Mira · In background"],
      ],
    );
  });

  it("keeps a clause that becomes the first as it was, so its words never fade", () => {
    const old = [item("needs", "Orin · Needs you", false), item("work", "Yuna · Thinking", true)];
    const next = [item("work", "Yuna · Thinking", false)];
    expect(going(old, next).map((clause) => [clause.key, clause.fate])).toEqual([
      ["needs", "leaves"],
      ["work", "stays"],
    ]);
  });

  it("holds the old words, separator included, in every place that was on screen", () => {
    // The first half shows what was; the new words and separators come in the second (Orin, C4).
    const old = [item("needs", "Orin · Needs you", false), item("work", "Yuna · Thinking", true)];
    const next = [item("work", "Yuna · Read", false)];
    const work = going(old, next).find((clause) => clause.key === "work");
    expect(work?.fate).toBe("changes");
    expect(work?.held).toEqual(old[1]);
    expect(work?.shown).toEqual(old[1]);
  });

  it("finishes a change it started when the latest words bring back the ones it faded out", () => {
    // A slow host hears that the old words faded only after newer records came; when those bring
    // back the words that just went, turning back to them would blink them, so the line finishes
    // its change and shows the latest after it, as a fast host does (replay-solo, Waiting@7120).
    const waiting = item("work", "Yuna · Waiting", false);
    const bash = item("work", "Yuna · Bash is running", false);
    const phase = outOf([waiting], [bash], new Set(), new Set());
    if (phase.kind !== "out") throw new Error("a change runs in two halves");
    expect(bringsBack(phase, [waiting])).toBe(true);
    expect(bringsBack(phase, [item("work", "Yuna · Read", false)])).toBe(false);
    expect(bringsBack(phase, [bash])).toBe(false);
    // The same words in another place arrive there; nothing turns back.
    expect(bringsBack(phase, [{ ...waiting, key: "retry" }])).toBe(false);
    // Words that never showed did not fade, so bringing them back blinks nothing.
    const unseen = outOf([waiting], [bash], new Set(["work"]), new Set());
    if (unseen.kind !== "out") throw new Error("a change runs in two halves");
    expect(bringsBack(unseen, [waiting])).toBe(false);
    // A clause that stays never faded, and one that leaves and comes back did.
    const needs = item("needs", "Orin · Needs you", false);
    const both = outOf([needs, { ...waiting, comma: true }], [needs], new Set(), new Set());
    if (both.kind !== "out") throw new Error("a change runs in two halves");
    expect(bringsBack(both, [needs])).toBe(false);
    expect(bringsBack(both, [needs, { ...waiting, comma: true }])).toBe(true);
  });

  it("sees a sentence as the same only with the same keys, words, and separators", () => {
    // A change of words or of a separator alone is a change to play (Orin, C1 and C2).
    const now = [item("needs", "Orin · Needs you", false), item("work", "Yuna · Thinking", true)];
    expect(same(now, [...now])).toBe(true);
    expect(same(now, [now[0]!, { ...now[1]!, text: "Yuna · Read" }])).toBe(false);
    expect(same(now, [now[0]!, { ...now[1]!, comma: false }])).toBe(false);
    expect(same(now, [now[0]!, { ...now[1]!, key: "retry" }])).toBe(false);
    expect(same(now, [now[0]!])).toBe(false);
  });

  describe("the separator after each place while places move (rule 6)", () => {
    const [ben, cleo, ada] = [
      item("ben", "Ben", false),
      item("cleo", "Cleo", true),
      item("ada", "Ada", true),
    ];
    const old = [ben, cleo, ada];
    const afterOf = (next: ReturnType<typeof item>[], unseen = new Set<string>()) =>
      Object.fromEntries(separatorsOf(going(old, next), next, unseen, new Set()));

    it("fades the one before the last clause as it leaves, with nothing after it", () => {
      expect(afterOf([ben, cleo])).toEqual({ ben: "whole", cleo: "fades" });
    });

    it("lets the first clause take the one after it", () => {
      expect(afterOf([{ ...cleo, comma: false }, ada])).toEqual({ ben: "fades", cleo: "whole" });
    });

    it("keeps the one between two clauses that stay against the earlier, as one in the middle leaves", () => {
      expect(afterOf([ben, ada])).toEqual({ ben: "whole", cleo: "fades" });
    });

    it("fades one whose words on a side change, so no separator stands alone", () => {
      expect(afterOf([ben, { ...cleo, text: "Dan" }])).toEqual({ ben: "fades", cleo: "fades" });
      // The words before it changing fade it too, while the one between two that stay is whole
      // (Orin, C6).
      expect(afterOf([{ ...ben, text: "Dan" }, cleo, ada])).toEqual({
        ben: "fades",
        cleo: "whole",
      });
    });

    it("keeps one whole while a clause arrives after it, before words that stay", () => {
      const next = [ben, cleo, { ...item("dan", "Dan", true) }, ada];
      expect(afterOf(next)).toEqual({ ben: "whole", cleo: "whole" });
    });

    it("keeps unseen the one that did not show as a newer change came", () => {
      const next = [ben, cleo, ada];
      expect(
        Object.fromEntries(separatorsOf(going(old, next), next, new Set(), new Set(["cleo"]))),
      ).toEqual({ ben: "whole", cleo: "hidden" });
    });

    it("fades one beside words that stay but have not shown, as a newer change comes mid-change", () => {
      // `Clauses.tsx` calls `outOf` again before the first change's new words showed; a clause whose
      // words are the same in the newer sentence stays yet is still unseen, so no separator may stand
      // whole beside it alone (Orin, C4).
      const [a, b] = [item("a", "A", false), item("b", "B", true)];
      const phase = outOf([a, b], [a, b], new Set(["a"]), new Set());
      expect(phase.kind === "out" && Object.fromEntries(phase.after)).toEqual({ a: "fades" });
      expect(afterOf([ben, cleo, ada], new Set(["ben"]))).toEqual({ ben: "fades", cleo: "whole" });
    });
  });

  it("counts as unseen after the first half each new separator that was not whole, never the last clause's", () => {
    // The last clause has no separator after it to be unseen (Orin, C10).
    const next = [item("ben", "Ben", false), item("cleo", "Cleo", true)];
    expect(unseenAfterOf(next, new Map([["ben", "whole"]]))).toEqual(new Set());
    expect(unseenAfterOf(next, new Map([["ben", "fades"]]))).toEqual(new Set(["ben"]));
  });

  it("moves its places as long as the old words take to go, and longer only for a long way", () => {
    expect(moveMsOf(0)).toBe(motion.changeMs);
    expect(moveMsOf(36)).toBe(motion.changeMs);
    expect(moveMsOf(90)).toBeCloseTo(200);
    expect(moveMsOf(10_000)).toBe(motion.changeMs + motion.enterMs);
  });
});

describe("the status line's surfaces", () => {
  const css = (name: string) =>
    readFileSync(
      join(import.meta.dirname, "../src/features/conversation/view", name),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//gu, "");
  const rule = (text: string, selector: string) =>
    new RegExp(`(?:^|\\})\\s*${selector}\\s*\\{([^}]*)\\}`, "u").exec(text)?.[1] ?? "";

  it("keeps one row at the marks' height that never wraps", () => {
    const line = rule(css("StatusLine.module.css"), "\\.line");
    expect(line).toContain("height: var(--size-mark-sm);");
    expect(line).toContain("white-space: nowrap;");
  });

  it("says the line's state with one dot that breathes, stands amber, or stands faint (owner, 2026-12-07)", () => {
    const sheet = css("StatusLine.module.css");
    const dot = rule(sheet, "\\.dot");
    expect(dot).toContain("width: var(--size-dot-default);");
    expect(dot).toContain("background: var(--color-status-working);");
    // The strength is the base less the breath, each registered, so a change of state crosses over
    // the change duration from the strength on screen; WebKit cuts it where an animation is taken off.
    expect(sheet).toMatch(/@property --dot-base \{\s*syntax: "<number>";/u);
    expect(sheet).toMatch(/@property --dot-depth \{\s*syntax: "<number>";/u);
    expect(sheet).toMatch(/@property --dot-wave \{\s*syntax: "<number>";/u);
    expect(dot).toContain("opacity: calc(var(--dot-base) - var(--dot-depth) * var(--dot-wave));");
    expect(dot).toMatch(/transition:\s*background-color var\(--motion-duration-change\)/u);
    expect(dot).toContain("--dot-base var(--motion-duration-change)");
    expect(dot).toContain("--dot-depth var(--motion-duration-change)");
    // The breath is never taken off the dot: it rests while the dot is still.
    expect(dot).toMatch(
      /animation:\s*breathe\s+var\(--motion-duration-breathe\)\s+var\(--motion-easing-breathe\)\s+infinite\s+alternate\s+paused;/u,
    );
    const working = rule(sheet, '\\.dot\\[data-tone="working"\\]');
    expect(working).toContain("--dot-depth: calc(1 - var(--motion-breathe-min-opacity));");
    expect(working).toContain("animation-play-state: running;");
    expect(working).not.toMatch(/(?:^|[\s;])animation:/u);
    expect(rule(sheet, '\\.dot\\[data-tone="attention"\\]')).toContain(
      "background: var(--color-status-needs-you);",
    );
    expect(rule(sheet, '\\.dot\\[data-tone="background"\\]')).toContain(
      "--dot-base: var(--motion-breathe-min-opacity);",
    );
  });

  it("opens one list above the line on the shared popover's glass (ADE craft rules, 1 and 14)", () => {
    const source = readFileSync(
      join(import.meta.dirname, "../src/features/conversation/view/StatusLine.tsx"),
      "utf8",
    );
    expect(source).toContain('{ side: "above", gap: sizes.space["8"], withinOpener: true }');
    expect(source).toContain("<Popover");
    // The list holds only its contents' room; the popover alone draws the glass and its shadow.
    const opened = rule(css("StatusLine.module.css"), "\\.opened");
    expect(opened).toContain("max-height: var(--layout-overlay-max-height);");
    expect(opened).not.toMatch(
      /(?:^|[\s;])(?:background|backdrop-filter|box-shadow|border)[a-z-]*:/u,
    );
  });

  it("starts a background task's row under its agent's name (owner, 2026-12-06)", () => {
    expect(rule(css("BackgroundList.module.css"), "\\.item")).toContain(
      "padding-inline: calc(var(--space-8) + var(--size-mark-sm) + var(--space-8)) var(--space-8);",
    );
    // The agent rows and the background's agent row start their marks at the same inset.
    expect(rule(css("AgentList.module.css"), "\\.item")).toContain(
      "padding: var(--space-6) var(--space-8);",
    );
    expect(rule(css("BackgroundList.module.css"), "\\.who")).toContain(
      "padding: var(--space-6) var(--space-8);",
    );
  });
});
