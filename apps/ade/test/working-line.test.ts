import { describe, expect, it } from "vitest";

import { workingLineOf } from "../src/features/conversation/model/working-line";

const line = (
  lead: { name: string | null; activity: string } | null,
  members: { name: string | null; activity: string }[],
) =>
  workingLineOf({
    lead,
    members,
    named: (name, activity) => `${name} · ${activity}`,
    list: (entries, more) => entries.join(", ") + (more === 0 ? "" : `, and ${more} more`),
  });

describe("the working line", () => {
  it("reads the lead's activity alone while only the lead works", () => {
    expect(line({ name: "Yuna", activity: "Thinking" }, [])).toBe("Thinking");
    expect(line(null, [])).toBeNull();
  });

  it("names each working agent while several work", () => {
    expect(
      line({ name: "Yuna", activity: "Thinking" }, [{ name: "Juno", activity: "Running Bash" }]),
    ).toBe("Yuna · Thinking, Juno · Running Bash");
  });

  it("never shows an activity without its agent's name", () => {
    // On 2026-12-02 the owner saw "Thinking" with no name beside agents at work.
    const shown = [
      line({ name: null, activity: "Thinking" }, [{ name: "Juno", activity: "Reading" }]),
      line({ name: "Yuna", activity: "Thinking" }, [{ name: null, activity: "Reading" }]),
      line(null, [
        { name: null, activity: "Thinking" },
        { name: "Juno", activity: "Reading" },
      ]),
    ];
    expect(shown).toEqual(["Juno · Reading", "Yuna · Thinking", "Juno · Reading"]);
    for (const each of shown) expect(each).not.toMatch(/(^|, ) ?·/u);
  });

  it("reads the lead's activity alone when it names no one, and nothing while the lead rests", () => {
    expect(line({ name: null, activity: "Thinking" }, [{ name: null, activity: "Reading" }])).toBe(
      "Thinking",
    );
    expect(line(null, [{ name: null, activity: "Reading" }])).toBeNull();
  });

  it("names three working agents, and past three the first two and how many more", () => {
    // Mira's frame 12: a group of marks shows three, and the line reads the same way.
    const at = (name: string) => ({ name, activity: "Thinking" });
    expect(line(at("Yuna"), [at("Kian"), at("Haru")])).toBe(
      "Yuna · Thinking, Kian · Thinking, Haru · Thinking",
    );
    expect(line(at("Yuna"), [at("Kian"), at("Haru"), at("Iris")])).toBe(
      "Yuna · Thinking, Kian · Thinking, and 2 more",
    );
  });
});
