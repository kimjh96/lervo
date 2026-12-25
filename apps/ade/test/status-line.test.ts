// The status line above the reply card (Lervo ADE rooms, "The working line"; owner, 2026-12-06):
// what it says, how its clauses change, and the glass list it opens.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createIntl } from "react-intl";
import { describe, expect, it } from "vitest";

import { backgroundLineOf } from "../src/features/conversation/model/background-line";
import {
  type LineContent,
  lineContentOf,
  type LinePause,
} from "../src/features/conversation/model/line-content";
import type { LineAgent } from "../src/features/conversation/model/working-line";
import {
  crossingOf,
  opensEnd,
  orderOf,
  type Phase,
  retarget,
  returning,
  same,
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
  type Shown = ReturnType<typeof item>;
  const placesOf = (phase: Phase) => (phase.kind === "crossing" ? phase.places : []);
  /** Each place as `[key, words it holds with the opacity they mount at, words it goes to]`. */
  const layersOf = (phase: Phase) =>
    placesOf(phase).map((place) => [
      place.key,
      place.layers.map((layer) => `${layer.item.text}@${layer.mounts}`),
      place.target?.text ?? null,
    ]);
  const afterOf = (phase: Phase) =>
    Object.fromEntries(
      placesOf(phase).flatMap((place) =>
        place.after === null ? [] : [[place.key, `${place.after.mounts}->${place.after.to}`]],
      ),
    );

  it("keeps a clause that stays as it was whole, so it never fades", () => {
    const old = [item("needs", "Orin · Needs you", false), item("work", "Yuna · Thinking", true)];
    const next = [item("needs", "Orin · Needs you", false), item("work", "Yuna · Read", true)];
    expect(layersOf(crossingOf(old, next))).toEqual([
      ["needs", ["Orin · Needs you@1"], "Orin · Needs you"],
      ["work", ["Yuna · Thinking@1", "Yuna · Read@0"], "Yuna · Read"],
    ]);
  });

  it("holds the old words whole and the new unseen in one place, to cross there", () => {
    // Both stand in the place from the first frame, so it is never empty (pli_e4f8928f).
    const phase = crossingOf(
      [item("work", "Yuna · Thinking", false)],
      [item("work", "Yuna · Read", false)],
    );
    expect(layersOf(phase)).toEqual([
      ["work", ["Yuna · Thinking@1", "Yuna · Read@0"], "Yuna · Read"],
    ]);
    expect(placesOf(phase).map((place) => [place.opens, place.arrived])).toEqual([[false, false]]);
    // Words of another kind are other words, even where they read the same.
    const retry = { ...item("work", "Yuna · Thinking", false), kind: "retry" as const };
    expect(layersOf(crossingOf([item("work", "Yuna · Thinking", false)], [retry]))).toEqual([
      ["work", ["Yuna · Thinking@1", "Yuna · Thinking@0"], "Yuna · Thinking"],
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
    const phase = crossingOf(old, next);
    expect(layersOf(phase)).toEqual([
      ["needs", ["Orin · Needs you@1"], null],
      ["work", ["Yuna · Thinking@1"], null],
      ["retry", ["Juno · Retrying@0"], "Juno · Retrying"],
      ["background", ["Mira · In background@1"], "Mira · In background"],
    ]);
    expect(placesOf(phase).map((place) => [place.key, place.opens, place.arrived])).toEqual([
      ["needs", false, false],
      ["work", false, false],
      ["retry", true, true],
      ["background", false, false],
    ]);
    expect(orderOf(["a", "b", "c"], ["c", "d"])).toEqual(["a", "b", "c", "d"]);
    expect(orderOf(["a", "b", "c"], ["d", "a"])).toEqual(["d", "a", "b", "c"]);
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
    const from = (next: Shown[]) => afterOf(crossingOf([ben, cleo, ada], next));

    it("fades the one before the last clause as it leaves, with nothing after it", () => {
      expect(from([ben, cleo])).toEqual({ ben: "1->1", cleo: "1->0" });
    });

    it("lets the first clause take the one after it, and fades the one of a first that leaves", () => {
      expect(from([{ ...cleo, comma: false }, ada])).toEqual({ ben: "1->0", cleo: "1->1" });
    });

    it("keeps whole the one between clauses on both sides before and after", () => {
      // A clause whose words change keeps its place, and the separator rides at the end of it, so
      // it never blinks (Mira, pli_da3097db).
      expect(from([ben, ada])).toEqual({ ben: "1->1", cleo: "1->0" });
      expect(from([{ ...ben, text: "Dan" }, cleo, ada])).toEqual({ ben: "1->1", cleo: "1->1" });
    });

    it("brings one in from unseen where a clause comes after a place that had none", () => {
      expect(afterOf(crossingOf([ben], [ben, cleo]))).toEqual({ ben: "0->1" });
      const next = [ben, cleo, item("dan", "Dan", true), ada];
      expect(from(next)).toEqual({ ben: "1->1", cleo: "1->1", dan: "0->1" });
      // A clause that arrives last has nothing after it, and one alone has none at all.
      expect(afterOf(crossingOf([ben], [{ ...cleo, comma: false }]))).toEqual({});
    });
  });

  describe("turning toward newer words mid-change (rule 1)", () => {
    const thinking = item("work", "Yuna · Thinking", false);
    const read = item("work", "Yuna · Read", false);
    const bash = item("work", "Yuna · Bash is running", false);
    const first = placesOf(crossingOf([thinking], [read]));

    it("keeps every words a place holds and adds the newer ones unseen", () => {
      // Each turns toward its new opacity from where it shows, so nothing blinks or cuts.
      const phase = retarget(first, [bash]);
      expect(layersOf(phase)).toEqual([
        [
          "work",
          ["Yuna · Thinking@1", "Yuna · Read@0", "Yuna · Bash is running@0"],
          "Yuna · Bash is running",
        ],
      ]);
      expect(placesOf(phase).map((place) => [place.opens, place.arrived])).toEqual([
        [false, false],
      ]);
    });

    it("turns words that come back around where they are, never as new words", () => {
      expect(layersOf(retarget(first, [thinking]))).toEqual([
        ["work", ["Yuna · Thinking@1", "Yuna · Read@0"], "Yuna · Thinking"],
      ]);
    });

    it("closes a place the newer words leave, and opens one they bring, empty", () => {
      const juno = item("retry", "Juno · Retrying", false);
      const phase = retarget(first, [juno]);
      expect(layersOf(phase)).toEqual([
        ["work", ["Yuna · Thinking@1", "Yuna · Read@0"], null],
        ["retry", ["Juno · Retrying@0"], "Juno · Retrying"],
      ]);
      expect(placesOf(phase).map((place) => [place.key, place.opens, place.arrived])).toEqual([
        ["work", false, false],
        ["retry", true, true],
      ]);
      // A place that arrived in this change stays one that arrived, and no longer opens.
      expect(
        placesOf(retarget(placesOf(phase), [{ ...juno, text: "Juno · Waiting" }])).map((place) => [
          place.key,
          place.opens,
          place.arrived,
        ]),
      ).toEqual([
        ["work", false, false],
        ["retry", false, true],
      ]);
    });

    it("keeps each separator where it mounted and turns it toward the newer sentence", () => {
      const [ben, cleo] = [item("ben", "Ben", false), item("cleo", "Cleo", true)];
      const both = placesOf(crossingOf([ben], [ben, cleo]));
      expect(afterOf(retarget(both, [ben]))).toEqual({ ben: "0->0" });
      expect(afterOf(retarget(placesOf(crossingOf([ben, cleo], [ben])), [ben, cleo]))).toEqual({
        ben: "1->1",
      });
      // One that never stood comes unseen, and none stands where nothing follows.
      expect(afterOf(retarget(placesOf(crossingOf([ben], [ben])), [ben, cleo]))).toEqual({
        ben: "0->1",
      });
      expect(afterOf(retarget(placesOf(crossingOf([ben], [ben])), [ben]))).toEqual({});
    });

    it("names the words the newer sentence brings back while they fade, by place", () => {
      // The line reads how far they faded before it turns back to them (rule 3).
      expect(returning(first, [thinking])).toEqual([{ key: "work", item: thinking }]);
      expect(returning(first, [read])).toEqual([]);
      expect(returning(first, [bash])).toEqual([]);
      // The same words in another place arrive there; nothing comes back.
      expect(returning(first, [{ ...thinking, key: "retry" }])).toEqual([]);
      // Words of a place that closes come back as it opens again.
      const closing = placesOf(retarget(first, [item("retry", "Juno · Retrying", false)]));
      expect(returning(closing, [read])).toEqual([{ key: "work", item: read }]);
    });
  });

  it("closes without clipping only a place with nothing shown after it", () => {
    const [ben, cleo] = [item("ben", "Ben", false), item("cleo", "Cleo", true)];
    const dan = item("dan", "Dan", false);
    const ends = (phase: Phase) => placesOf(phase).map((_, at) => opensEnd(placesOf(phase), at));
    expect(ends(crossingOf([ben, cleo], [ben]))).toEqual([false, true]);
    expect(ends(crossingOf([ben, cleo], [{ ...cleo, comma: false }]))).toEqual([false, false]);
    expect(ends(crossingOf([ben], [dan]))).toEqual([true, false]);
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
    // The breath is the shared `--lervo-breath`, which `motion.css` registers and breathes once.
    expect(sheet).not.toContain("@keyframes");
    expect(dot).toContain(
      "opacity: calc(var(--dot-base) - var(--dot-depth) * var(--lervo-breath));",
    );
    expect(dot).toMatch(/transition:\s*background-color var\(--motion-duration-change\)/u);
    expect(dot).toContain("--dot-base var(--motion-duration-change)");
    expect(dot).toContain("--dot-depth var(--motion-duration-change)");
    // The breath is never taken off the dot: it rests while the dot is still.
    expect(dot).toMatch(
      /animation:\s*global\(lervo-breathe\)\s+var\(--motion-duration-breathe\)\s+var\(--motion-easing-breathe\)\s+infinite\s+alternate\s+paused;/u,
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
    // The lists hold only their contents' room; the popover alone draws the glass and its shadow.
    const lists = rule(css("StatusLine.module.css"), "\\.lists");
    const opened = rule(css("StatusLine.module.css"), "\\.opened");
    expect(lists).toContain("max-height: var(--layout-overlay-max-height);");
    expect(lists).toContain("overflow: auto;");
    // The glass reaches past the popover, so the popover itself neither clips nor scrolls.
    expect(opened).not.toMatch(/(?:^|[\s;])(?:overflow|max-height|clip-path|contain)[a-z-]*:/u);
    for (const part of [opened, lists])
      expect(part).not.toMatch(
        /(?:^|[\s;])(?:background|backdrop-filter|box-shadow|border(?!-radius))[a-z-]*:/u,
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
