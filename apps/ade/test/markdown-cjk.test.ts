import { Lexer } from "marked";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { lexBlocks } from "../src/features/conversation/view/markdown/lexer";
import Markdown from "../src/features/conversation/view/markdown/Markdown/Markdown";

const render = (text: string) =>
  renderToStaticMarkup(createElement(Markdown, { text })).replaceAll("&quot;", '"');

describe("emphasis beside CJK text", () => {
  it("closes bold after a quotation mark that a Korean particle follows", () => {
    // The owner's case of 2026-11-30: the asterisks showed as text.
    const html = render('**"NC 받기는 아직 준비 중이에요"**를 그대로 써도 될까요?');
    expect(html).toContain('<strong>"NC 받기는 아직 준비 중이에요"</strong>를 그대로 써도 될까요?');
    expect(html).not.toContain("*");
  });

  it.each([
    ['**"NC"**를 받습니다', '<strong>"NC"</strong>를 받습니다'],
    ["**(준비 중)**는 어떤가요", "<strong>(준비 중)</strong>는 어떤가요"],
    ["**[문서](https://example.com)**를", "</span></strong>를"],
    ['*"기울임"*을 씁니다', '<em>"기울임"</em>을 씁니다'],
    ['***"둘 다"***를', '<em><strong>"둘 다"</strong></em>를'],
    ['~~"취소"~~를 지웁니다', '<del>"취소"</del>를 지웁니다'],
    ["**+**를 누르세요", "<strong>+</strong>를 누르세요"],
    ["**_굵은 기울임_**을", "<strong><em>굵은 기울임</em></strong>을"],
    // An opener that follows a CJK character opens before punctuation too.
    ["결과는**(성공)**입니다", "결과는<strong>(성공)</strong>입니다"],
    ["これは**「重要」**です", "これは<strong>「重要」</strong>です"],
    ["这是**“重要”**的", "这是<strong>“重要”</strong>的"],
    // One character between two runs: the second run still opens before punctuation.
    ["**A**가**(B)**는", "<strong>A</strong>가<strong>(B)</strong>는"],
    // A character outside the Basic Multilingual Plane is one character.
    ['𠮷**"x"**𠮷', '𠮷<strong>"x"</strong>𠮷'],
  ])("reads %s as its writer means it", (text, expected) => {
    const html = render(text);
    expect(html).toContain(expected);
    expect(html).not.toMatch(/[*~]/u);
  });

  it("closes bold after inline code that a particle follows", () => {
    const html = render("**`code`**가 맞습니다");
    expect(html).toMatch(/<strong><code class="[^"]*">code<\/code><\/strong>가 맞습니다/u);
  });

  it("reads English beside Korean as before", () => {
    const html = render('**"quoted"**를 and **bold** english **"q"** end, 2*3*4');
    expect(html).toContain('<strong>"quoted"</strong>를 and <strong>bold</strong> english');
    expect(html).toContain('<strong>"q"</strong> end, 2<em>3</em>4');
  });

  it("keeps the asterisks of code", () => {
    const span = render('`**"굵게 아님"**를` 그대로, **`a ** b`**가');
    expect(span).toMatch(/<code class="[^"]*">\*\*"굵게 아님"\*\*를<\/code> 그대로/u);
    expect(span).toMatch(/<strong><code class="[^"]*">a \*\* b<\/code><\/strong>가/u);
    const fenced = render('```\n**"코드"**를\n```\n\n    **(들여쓴 코드)**는');
    expect(fenced).toContain('**"코드"**를');
    expect(fenced).toContain("**(들여쓴 코드)**는");
    expect(fenced).not.toContain("<strong>");
  });

  it("reads emphasis in every block that holds text", () => {
    const html = render(
      [
        '# **"제목"**을',
        '- **"목록"**을',
        '> **"인용"**을',
        '| **"머리"**를 |\n| --- |\n| **(칸)**는 |',
      ].join("\n\n"),
    );
    for (const text of ['"제목"', '"목록"', '"인용"', '"머리"', "(칸)"])
      expect(html).toContain(`<strong>${text}</strong>`);
    expect(html).not.toContain("*");
  });

  it("leaves what CommonMark and the amendment both leave", () => {
    // An opener without a closer, an escaped asterisk, and asterisks that stand alone.
    expect(render('**"닫지 않음"을')).toContain('**"닫지 않음"을');
    expect(render('\\**"이스케이프"**를')).not.toContain("<strong>");
    expect(render("별표 * 하나와 2 * 3 * 4")).not.toContain("<em>");
    // An underscore never closes before a letter, in CJK text as in English.
    expect(render('_"밑줄"_을 그리고 snake_case_변수')).not.toContain("<em>");
    expect(render("_**굵은 기울임**_을")).toContain("_<strong>굵은 기울임</strong>_을");
    // Emphasis that already worked keeps its reading.
    expect(render('이것은 **강조**입니다, "**가**"와 (**나**)')).toContain(
      '이것은 <strong>강조</strong>입니다, "<strong>가</strong>"와 (<strong>나</strong>)',
    );
  });
});

/** A repeatable stream of numbers in [0, 1) (mulberry32). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

describe("text without CJK characters", () => {
  const pieces = [
    ..."ab1 \n\t\"'()[].,!?:;-+=<>&$#@/\\`|é—“”’😀",
    ..."* * _ ~".split(" "),
    ...["**", "***", "__", "~~", "word", "ß", "я", "[a](b)", "`c`", "<b>", "\n\n", "- ", "> "],
  ];

  it("parses exactly as marked parses it", () => {
    const next = random(20261130);
    let compared = 0;
    for (let sample = 0; sample < 20000; sample += 1) {
      let text = "";
      const length = 1 + Math.floor(next() * 24);
      for (let piece = 0; piece < length; piece += 1)
        text += pieces[Math.floor(next() * pieces.length)];
      expect(lexBlocks(text), JSON.stringify(text)).toEqual(Lexer.lex(text, { gfm: true }));
      compared += 1;
    }
    expect(compared).toBe(20000);
  });

  it("parses a reply's ordinary Markdown exactly as marked parses it", () => {
    const reply = [
      "## Result",
      'Checks **passed** with `pnpm test`, *"quoted"* and **(noted)**, ~~"gone"~~.',
      "- [x] **lint**\n- _tests_ and __more__ and a_b_c",
      "```ts\nconst product = 2 ** 3; // **not bold**\n```",
      '> **"Not run"**: WSL.',
      '| **Check** | *Result* |\n| --- | --- |\n| `a ** b` | **"passed"** |',
      "A [**link**](https://example.com) and 2*3*4 and \\*escaped\\*.",
    ].join("\n\n");
    expect(lexBlocks(reply)).toEqual(Lexer.lex(reply, { gfm: true }));
  });
});
