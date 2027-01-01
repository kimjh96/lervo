// ADR-1101: a prompt's answer stays within what the provider shows whole.
import { describe, expect, it, vi } from "vitest";

import {
  fitPromptAnswer,
  promptAnswerRoom,
  WAITING_SECTION,
  type PromptAnswerParts,
} from "../src/prompt-answer-sections.js";

const LIMIT = 2_000;
const RULES = { text: `RULES ${"r".repeat(394)}` };
const waiting = (name: keyof typeof WAITING_SECTION, characters: number) => ({
  name: WAITING_SECTION[name],
  text: name.padEnd(characters, "."),
  shown: vi.fn(async () => undefined),
});
const parts = (given: Partial<PromptAnswerParts> = {}): PromptAnswerParts => ({
  base: "BASE ".padEnd(300, "b"),
  knowledge: null,
  memory: null,
  waiting: [],
  bootstrapNotice: null,
  ending: RULES,
  ...given,
});

describe("a prompt's answer within the provider's limit", () => {
  it("joins every section in order when they fit exactly, and leaves nothing out", () => {
    const given = {
      knowledge: "KNOWLEDGE",
      memory: "MEMORY",
      waiting: [waiting("oldMessages", 20), waiting("proposals", 20)],
      bootstrapNotice: "NOTICE",
    };
    const whole = fitPromptAnswer(parts(given), null);
    expect(whole.text.replace(/([.br])\1+/gu, "$1")).toBe(
      "BASE b\n\nKNOWLEDGE\n\nMEMORY\n\noldMessages.\n\nproposals.\nNOTICE\n\nRULES r",
    );
    expect(fitPromptAnswer(parts(given), whole.text.length)).toEqual(whole);
    expect(whole.shown).toHaveLength(2);
    const tight = fitPromptAnswer(parts({ ...given, waiting: [] }), whole.text.length);
    expect(tight.text).not.toContain("Left out");
  });

  it("lets the last waiting sections wait, by name, and says which were shown", () => {
    const sections = [
      waiting("oldMessages", 300),
      waiting("outgrownCommands", 200),
      waiting("proposals", 900),
    ];
    const memory = "MEMORY".padEnd(200, "m");
    const one = fitPromptAnswer(parts({ memory, waiting: sections }), LIMIT);
    expect(one.shown.map(({ name }) => name)).toEqual([
      WAITING_SECTION.oldMessages,
      WAITING_SECTION.outgrownCommands,
    ]);
    expect(one.text).toContain(`up to ${LIMIT} characters: ${WAITING_SECTION.proposals}.`);
    expect(one.text).toContain(memory);
    expect(one.text).not.toContain("proposals...");
    expect(one.text.length).toBeLessThanOrEqual(LIMIT);
    expect(one.text.endsWith(RULES.text)).toBe(true);
    const none = fitPromptAnswer(
      parts({ memory, waiting: [waiting("oldMessages", 6_000)] }),
      LIMIT,
    );
    expect(none.shown).toEqual([]);
    expect(none.text).toContain(WAITING_SECTION.oldMessages);
    expect(none.text).toContain(memory);
  });

  it("cuts the base only when it does not fit beside the rules, by characters and not bytes", () => {
    const ending = { text: `RULES ${"r".repeat(1_394)}` };
    for (const base of ["BASE ".padEnd(900, "b"), "BASE ".padEnd(900, "가")]) {
      const answer = fitPromptAnswer(parts({ base, ending }), LIMIT);
      expect(answer.baseCut).toBe(true);
      expect(answer.text).toHaveLength(LIMIT);
      expect(answer.text.startsWith(base.slice(0, 400))).toBe(true);
      expect(answer.text).toContain("Lervo context cut here for room");
      expect(answer.text.endsWith(`\n\n${ending.text}`)).toBe(true);
    }
  });

  it("splits no character where it cuts the base", () => {
    const ending = { text: `RULES ${"r".repeat(1_394)}` };
    for (const start of ["B", "BB"]) {
      const { text } = fitPromptAnswer(parts({ base: start + "😀".repeat(450), ending }), LIMIT);
      expect(text).not.toMatch(/\p{Surrogate}/u);
      expect(LIMIT - text.length).toBeLessThanOrEqual(1);
    }
  });

  it("gives up the names, then the notice of a fresh clone, then the base, before the rules leave the limit", () => {
    const base = "BASE ".padEnd(900, "b");
    const sections = [waiting("oldMessages", 100)];
    const fit = (characters: number) =>
      fitPromptAnswer(
        parts({
          ...{ base, waiting: sections, bootstrapNotice: "NOTICE".padEnd(100, "n") },
          ending: { text: "r".repeat(characters) },
        }),
        LIMIT,
      );
    const given = ({ text }: { text: string }) =>
      [WAITING_SECTION.oldMessages, "NOTICE", "cut here for room"].filter((each) =>
        text.includes(each),
      );
    const answers = [1_500, LIMIT - 250, LIMIT - 120, LIMIT - 2].map(fit);
    expect(answers.map(given)).toEqual([
      [WAITING_SECTION.oldMessages, "NOTICE", "cut here for room"],
      ["NOTICE", "cut here for room"],
      ["cut here for room"],
      [],
    ]);
    for (const answer of answers) {
      expect(answer.text.length).toBeLessThanOrEqual(LIMIT);
      expect(answer.shown).toEqual([]);
    }
    expect(fit(LIMIT + 1).text.endsWith("r".repeat(LIMIT + 1))).toBe(true);
  });

  it("gives a recorded section only room that every notice leaves it", () => {
    const bootstrapNotice = "NOTICE";
    const knowledge = "KNOWLEDGE";
    const beside = {
      baseCharacters: parts().base.length,
      bootstrapNotice,
      endingCharacters: RULES.text.length,
      taken: knowledge,
    };
    const room = promptAnswerRoom(beside, LIMIT);
    expect(room).toBeGreaterThan(500);
    const memory = "m".repeat(room);
    const all = (["stoppedServices", "oldMessages", "outgrownCommands", "proposals"] as const).map(
      (name) => waiting(name, LIMIT),
    );
    const answer = fitPromptAnswer(
      parts({ knowledge, memory, bootstrapNotice, waiting: all }),
      LIMIT,
    );
    expect(answer.text).toContain(memory);
    expect(answer.text).toContain(knowledge);
    // One line break, not two, stands before the bootstrap notice.
    expect(answer.text).toHaveLength(LIMIT - 1);
    expect(promptAnswerRoom({ ...beside, baseCharacters: LIMIT }, LIMIT)).toBe(0);
  });
});
