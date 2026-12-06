// The status line above the reply card (Lervo ADE rooms, "The working line"; owner, 2026-12-06):
// what it says, how its clauses change, and the glass list it opens.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";

import { motion } from "../src/design/generated/motion";
import { backgroundLineOf } from "../src/features/conversation/model/background-line";
import {
  type LineContent,
  lineContentOf,
  type LinePause,
} from "../src/features/conversation/model/line-content";
import type { LineAgent } from "../src/features/conversation/model/working-line";
import { going, moveMsOf, separatorsOf } from "../src/features/conversation/view/clause-change";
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
  it("reads one agent at work alone as its activity, its mark saying who", () => {
    const content = contentOf([yuna]);
    expect(read(content)).toEqual(["Thinking"]);
    expect(content?.marks).toEqual(["agt_Yuna"]);
    expect(content?.opens).toBe(false);
    expect(content?.tone).toBe("working");
  });

  it("shows the working dot while no agent has a mark, as while the workspace is created", () => {
    const content = contentOf([agent(null, "Creating the workspace", { lead: true })]);
    expect(content?.dot).toBe(true);
    expect(content?.marks).toEqual([]);
    expect(read(content)).toEqual(["Creating the workspace"]);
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
    // Work in the background alone opens the list too, in the quiet ring.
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

  it("leaves off the agents the shown team does not name", () => {
    expect(read(contentOf([yuna, agent(null, "Thinking")]))).toEqual(["Thinking"]);
  });

  it("says a stopped loop while nothing else is on it, and its short words where those do not fit", () => {
    const loop = linePause(intl, { decider: "Yuna" });
    expect(loop.short).toBe("Stopped in a loop · reply to resume");
    expect(read(contentOf([], null, loop))).toEqual([loop.full, loop.short]);
    expect(read(contentOf([], null, linePause(intl, { decider: null })))).toEqual([
      "Agents stopped · Reply to start again",
      "Stopped · reply to start again",
    ]);
    expect(contentOf([], null, null)).toBeNull();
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
