import { describe, expect, it } from "vitest";

import { OMITTED_OWNER_TEXT, ownerSaid, ownerWordsExcerpt } from "../src/owner-words.js";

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
  it("holds one sentence of a message that starts with @names (pli_0c96a5fb)", () => {
    // The owner's message of 2026-12-03T23:17:41Z, quoted one sentence at a time.
    const message =
      "@Yuna  에이전트끼리 하는 말도 포함해서 대화방의 모든 메시지는 한국어 해요체로 해. PR이랑 커밋, 문서는 영어 그대로.";
    expect(
      ownerSaid(
        message,
        "에이전트끼리 하는 말도 포함해서 대화방의 모든 메시지는 한국어 해요체로 해.",
      ),
    ).toBe(true);
    expect(
      ownerSaid(
        message,
        "@Yuna 에이전트끼리 하는 말도 포함해서 대화방의 모든 메시지는 한국어 해요체로 해",
      ),
    ).toBe(true);
    expect(ownerSaid(message, "PR이랑 커밋, 문서는 영어 그대로.")).toBe(true);
    expect(ownerSaid(message, "PR이랑  커밋,\n문서는 영어 그대로")).toBe(true);
    expect(ownerSaid("@Juno @Bora, 이건 지금 고쳐.", "이건 지금 고쳐")).toBe(true);
    expect(ownerSaid("이 문장은\n두 줄이야. 다음 문장.", "이 문장은 두 줄이야.")).toBe(true);
    // Leaving out the names never lets a piece of a sentence through.
    expect(ownerSaid(message, "대화방의 모든 메시지는 한국어 해요체로 해.")).toBe(false);
    expect(ownerSaid(message, "@Yuna")).toBe(false);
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
