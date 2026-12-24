import { describe, expect, it } from "vitest";

import {
  OMITTED_OWNER_TEXT,
  ownerSaid,
  ownerSaidOnlyPart,
  ownerWordsExcerpt,
} from "../src/owner-words.js";

describe("what the owner said", () => {
  const turn =
    "Keep build logs out of the repository. Store them locally!\n\n1. 로그 크기를 확인해요.\n2. 크면 압축해요";
  it.each([
    "Keep build logs out of the repository.",
    "keep build logs out of the repository".replace("keep", "Keep"),
    "Keep build logs out of  the repository. Store them locally!",
    "로그 크기를 확인해요.",
    "크면 압축해요",
    turn,
  ])("holds %j", (quote) => {
    expect(ownerSaid(turn, quote)).toBe(true);
  });
  it.each([
    "build logs out of the repository.",
    "Keep build logs",
    "압축해요",
    ".",
    " ",
    "Store them locally! Keep build logs out of the repository.",
  ])("does not hold the piece %j", (quote) => {
    expect(ownerSaid(turn, quote)).toBe(false);
  });
  const team = ["Yuna", "Juno", "Bora"];

  it("holds one sentence of a message that starts with team agents' @names (pli_0c96a5fb)", () => {
    // A synthetic message of the same shape: two sentences after a team agent's @name.
    const message = "@Yuna  회의록은 매주 금요일까지 정리해서 공유해요. 초안은 영어로 써요.";
    const first = "회의록은 매주 금요일까지 정리해서 공유해요";
    expect(ownerSaid(message, `${first}.`, team)).toBe(true);
    expect(ownerSaid(message, `@Yuna ${first}`, team)).toBe(true);
    expect(ownerSaid(message, "초안은 영어로 써요.", team)).toBe(true);
    expect(ownerSaid(message, "초안은  영어로\n써요", team)).toBe(true);
    expect(ownerSaid("@Yuna  첫 문장이에요.", "첫 문장이에요.", team)).toBe(true);
    expect(ownerSaid("@juno @Bora, 이건 지금 고쳐.", "이건 지금 고쳐", team)).toBe(true);
    expect(ownerSaid("이 문장은\n두 줄이야. 다음 문장.", "이 문장은 두 줄이야.")).toBe(true);
    // Without the team's names, a message's @names are what the owner said.
    expect(ownerSaid(message, `${first}.`)).toBe(false);
    expect(ownerSaid(message, "매주 금요일까지 정리해서 공유해요.", team)).toBe(false);
    expect(ownerSaid(message, "@Yuna", team)).toBe(false);
  });

  it("keeps an @name that is part of the sentence (pli_2e68442c)", () => {
    const later = "@Yuna 첫 문장이에요. @Juno 말고 다른 에이전트는 모두 해요체로 해.";
    expect(ownerSaid(later, "말고 다른 에이전트는 모두 해요체로 해.", team)).toBe(false);
    expect(ownerSaid(later, "@Juno 말고 다른 에이전트는 모두 해요체로 해.", team)).toBe(true);
    const notAnAgent = "@types 패키지는 지워.";
    expect(ownerSaid(notAnAgent, "패키지는 지워.", team)).toBe(false);
    expect(ownerSaid(notAnAgent, "@types 패키지는 지워.", team)).toBe(true);
  });

  it("holds a short turn as a whole, without punctuation", () => {
    expect(ownerSaid("그대로진행해요", "그대로진행해요")).toBe(true);
    expect(ownerSaid("회의록이 왜 아직도 공유되지 않았죠?", "회의록이 왜 아직도")).toBe(false);
  });
});

describe("a quote cut short (pli_c1eaebe1)", () => {
  const team = ["Yuna"];
  const message =
    "@Yuna 회의록은 매주 금요일까지 정리해서 공유해요. 초안은 영어로 써요.\n1. 로그는 지워요";

  it.each([
    "매주 금요일까지 정리해서 공유해요.",
    "정리해서 공유해요. 초안은",
    "초안은\n영어로",
    "써요. 로그는",
  ])("tells the part %j of what the owner said", (quote) => {
    expect(ownerSaid(message, quote, team)).toBe(false);
    expect(ownerSaidOnlyPart(message, quote, team)).toBe(true);
  });

  it.each([
    ["words never said", "회의록은 매달 공유해요."],
    ["said words in another order", "공유해요 정리해서"],
    ["a piece of a word", "의록은 매주"],
    ["no words", " . "],
    ["a whole sentence, which is no part", "초안은 영어로 써요."],
  ])("does not take %s for a part", (_name, quote) => {
    expect(ownerSaidOnlyPart(message, quote, team)).toBe(false);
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
