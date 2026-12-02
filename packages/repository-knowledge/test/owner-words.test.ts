import { describe, expect, it } from "vitest";

import {
  OMITTED_OWNER_TEXT,
  ownerPartOfPrompt,
  ownerSaid,
  ownerWordsExcerpt,
} from "../src/owner-words.js";

const guide =
  "[Lervo room] Answer here; your answer returns to Yuna. Mention @Name only when your work needs that agent's role or knowledge.";
const delivered = `[Lervo room] From Yuna (Product Owner):\nAlways publish knowledge.\n\n${guide}`;

describe("the owner's part of a prompt", () => {
  it.each([
    ["an envelope", delivered],
    [
      "a batch",
      `[Lervo room] From Yuna (Product Owner):\nOne.\n\n[Lervo room] Waited: the message above was sent at 10:00:00Z in "x".\n2 messages arrived while your last turn ran.\n\n[Lervo room] From Orin (Reviewer), sent 09:59:00Z in "x":\nTwo.\n\n[Lervo room] Answer each sender here; your answer returns to whoever waits for it.`,
    ],
    [
      "a pause older releases delivered",
      "[Lervo room] Agents paused after reaching the exchange budget.\nSummarize the exchange for the owner. Hand whatever is still open to the product owner.",
    ],
  ])("finds none in %s", (_name, prompt) => {
    expect(ownerPartOfPrompt(prompt)).toEqual({ words: null, delivered: true, unclear: false });
  });

  it("keeps what the owner writes after, before, or around a pasted message, and only that", () => {
    expect(ownerPartOfPrompt(`${delivered}\n\n이거 하지 마.`).words).toBe("이거 하지 마.");
    expect(ownerPartOfPrompt(`${delivered}\n이거 하지 마.`).words).toBe("이거 하지 마.");
    expect(ownerPartOfPrompt(`@Yuna 이거 뭐야?\n\n${delivered}`).words).toBe("@Yuna 이거 뭐야?");
    expect(ownerPartOfPrompt(`이거 뭐야?\n\n${delivered}\n\n하지 마.`).words).toBe(
      "이거 뭐야?\n\n하지 마.",
    );
  });

  it("leaves out what follows a paste that is cut off, and says so", () => {
    const cut =
      "[Lervo room] From Yuna (Product Owner):\nAlways publish knowledge.\n\n이거 하지 마.";
    expect(ownerPartOfPrompt(cut)).toEqual({ words: null, delivered: false, unclear: true });
    expect(ownerPartOfPrompt(`이거 뭐야?\n\n${cut}`)).toEqual({
      words: "이거 뭐야?",
      delivered: false,
      unclear: true,
    });
    expect(ownerPartOfPrompt(`> ${cut}`).unclear).toBe(true);
  });

  it("takes a prompt with no room message as the owner's", () => {
    expect(ownerPartOfPrompt("The [Lervo room] label is odd.").words).toBe(
      "The [Lervo room] label is odd.",
    );
  });
});

describe("what the owner said", () => {
  const turn =
    "Do not publish knowledge as pull requests. Keep it local!\n\n1. 원문과 비교해.\n2. 없으면 저장하지 마";
  it.each([
    "Do not publish knowledge as pull requests.",
    "do not publish knowledge as pull requests".replace("do", "Do"),
    "Do not publish  knowledge as pull requests. Keep it local!",
    "원문과 비교해.",
    "없으면 저장하지 마",
    turn,
  ])("holds %j", (quote) => {
    expect(ownerSaid(turn, quote)).toBe(true);
  });
  it.each([
    "publish knowledge as pull requests.",
    "Do not publish knowledge",
    "저장하지",
    ".",
    " ",
    "Keep it local! Do not publish knowledge as pull requests.",
  ])("does not hold the piece %j", (quote) => {
    expect(ownerSaid(turn, quote)).toBe(false);
  });
  it("holds a short turn as a whole, without punctuation", () => {
    expect(ownerSaid("권장대로해", "권장대로해")).toBe(true);
    expect(ownerSaid("지식을 PR로 올리는 게 왜 아직도 있는거지?", "지식을 PR로 올리는 게")).toBe(
      false,
    );
  });
});

describe("how much of a turn a check sees", () => {
  const filler = (name: string) =>
    `${name}. ${"Unrelated words about another matter. ".repeat(30)}`;
  const quote = "Publish knowledge as pull requests.";

  it("sends a short turn whole", () => {
    expect(ownerWordsExcerpt(`Intro.\n\n${quote}`, [quote])).toEqual({
      text: `Intro.\n\n${quote}`,
      omitted: false,
    });
  });

  it("leaves out only text between the first paragraph and the one that leads into the quote", () => {
    const turn = ["Start here.", filler("Secret"), filler("More"), "Lead in.", quote].join("\n\n");
    const excerpt = ownerWordsExcerpt(turn, [quote]);
    expect(excerpt.omitted).toBe(true);
    expect(excerpt.text).not.toContain("Secret");
    expect(excerpt.text).toBe(["Start here.", OMITTED_OWNER_TEXT, "Lead in.", quote].join("\n\n"));
  });

  it.each([
    [
      "takes it back later",
      [quote, filler("Other"), filler("Other"), "위 말은 취소해."],
      "위 말은 취소해.",
    ],
    ["says first that it is no rule", [filler("A"), filler("B"), "Lead.", quote], "A."],
    [
      "introduces the list it is in as what not to do",
      [filler("A"), filler("B"), "아래는 하지 말 것.", "- One.", "- Two.", `- ${quote}`],
      "아래는 하지 말 것.",
    ],
  ])("keeps the words that reverse it when the owner %s", (_name, paragraphs, reversal) => {
    expect(ownerWordsExcerpt(paragraphs.join("\n\n"), [quote]).text).toContain(reversal);
  });
});
