import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { pieces, reply } from "../harness/streaming/reply";
import { BlockSplitter } from "../src/features/conversation/view/markdown/blocks";
import Markdown from "../src/features/conversation/view/markdown/Markdown/Markdown";
import { settleTail } from "../src/features/conversation/view/markdown/settle";

const render = (text: string, live: boolean) =>
  renderToStaticMarkup(createElement(Markdown, { text, live })).replaceAll(/ class="[^"]*"/gu, "");

describe("the end of a streaming reply", () => {
  it("closes inline syntax that is still open, so no raw marks show", () => {
    expect(settleTail("먼저 **도착한 글자")).toBe("먼저 **도착한 글자**");
    expect(settleTail("**bold** and *it")).toBe("**bold** and *it*");
    expect(settleTail("***both")).toBe("***both***");
    expect(settleTail("~~gone")).toBe("~~gone~~");
    expect(settleTail("use `co")).toBe("use `co`");
    expect(settleTail("see [the spec](docs/spec")).toBe("see [the spec](docs/spec)");
    expect(settleTail('지금은 **"글자"')).toBe('지금은 **"글자"**');
    // The closing marks sit before trailing whitespace, where they still close.
    expect(settleTail("**bold ")).toBe("**bold** ");
    expect(render("먼저 **도착한 글자", true)).toBe(
      "<div><p>먼저 <strong>도착한 글자</strong></p></div>",
    );
    expect(render("먼저 **도착한 글자", false)).toContain("**도착한");
  });

  it("closes emphasis exactly where the final text closes it, beside Korean as beside English", () => {
    // A closing run right before a particle closes under the CJK-friendly rule, so the bold
    // holds through the stream and the rest of the paragraph stays plain.
    const closes = [
      '**"인용"**은 그대로이고 뒤에 글이 더 옵니다',
      "**굵게(괄호)**를 쓰고 뒤에 글이 더 옵니다",
    ];
    for (const text of closes) {
      expect(settleTail(text)).toBe(text);
      expect(render(text, false)).toMatch(/<strong>[^<]+<\/strong>[은를]/u);
      for (let end = 1; end <= text.length; end += 1) {
        const frame = render(text.slice(0, end), true);
        expect(frame).not.toContain("*");
        expect(frame).not.toMatch(/<strong>[^<]*<strong>/u);
        expect(frame).not.toMatch(/<strong>[^<]*뒤에/u);
      }
      expect(render(text, true)).toBe(render(text, false));
    }
    expect(render('**"인용"**은', true)).toBe(
      "<div><p><strong>&quot;인용&quot;</strong>은</p></div>",
    );
    // A closing run the final text refuses, after punctuation and before a letter with no CJK
    // text beside it, clears the mark open before it: the pair reads as written, as it will.
    const refused = '**"quoted"**word and the rest';
    expect(settleTail(refused)).toBe(refused);
    expect(render(refused, false)).toContain("**&quot;quoted&quot;**word");
    expect(render(refused, true)).toBe(render(refused, false));
    expect(settleTail("~~(a)~~b and the rest")).toBe("~~(a)~~b and the rest");
    expect(settleTail("**ok \u{1F44D}**word")).toBe("**ok \u{1F44D}**word");
    // Emphasis that opens after it still closes.
    expect(settleTail('**"quoted"**word and **real')).toBe('**"quoted"**word and **real**');
    // A closing run after a letter closes in English too.
    expect(settleTail("**foo**bar and more")).toBe("**foo**bar and more");
    expect(render("**foo**bar and more", true)).toBe(
      "<div><p><strong>foo</strong>bar and more</p></div>",
    );
  });

  it("agrees with the final render on every closing run, since both read the lexer's mask", () => {
    const cases = [
      // Closes beside CJK text: bold in the stream and in the final render.
      ['**"인용"**은 그대로이고 뒤에 글이 더 옵니다', true],
      ["**굵게(괄호)**를 쓰고 뒤에 글이 더 옵니다", true],
      ["~~(지움)~~을 쓰고 뒤에 글이 더 옵니다", true],
      // Refused with no CJK text beside it: as written in both.
      ['**"quoted"**word and the rest', false],
      ["~~(a)~~b and the rest", false],
      // Closes by plain CommonMark.
      ["**foo**bar and the rest", true],
    ] as const;
    for (const [text, closes] of cases) {
      const final = render(text, false);
      expect(final.includes("<strong>") || final.includes("<del>"), text).toBe(closes);
      expect(final.includes("**") || final.includes("~~"), text).toBe(!closes);
      // The whole text, and the text as it streams past the closing run, draw as the final render does.
      expect(render(text, true), text).toBe(final);
      expect(settleTail(text), text).toBe(text);
    }
  });

  it("closes past an open run of the other mark, as the final render does", () => {
    // `***` closes the strong and then the emphasis around the strikethrough that never closed.
    const text = "*a ~~b **c*** and the rest";
    expect(settleTail(text)).toBe(text);
    expect(render(text, false)).toContain("<strong>c</strong></em>");
    expect(render(text, true)).toBe(render(text, false));
  });

  it("drops marks that mark nothing yet and never drops a word", () => {
    expect(settleTail("a **")).toBe("a ");
    expect(settleTail("**bold*")).toBe("**bold**");
    expect(settleTail("use `")).toBe("use ");
    expect(settleTail("para\n- ")).toBe("para\n");
    expect(settleTail("text\n\n---")).toBe("text\n\n");
    expect(settleTail("- a\n- ")).toBe("- a\n");
    // A marker that dropping its marks leaves alone goes with them.
    expect(settleTail("text\n2. two\n- **")).toBe("text\n2. two\n");
    expect(settleTail("- a\n- `")).toBe("- a\n");
    expect(settleTail("1. one\n2. ")).toBe("1. one\n");
    // Marks that are not syntax stay as written.
    expect(settleTail("a * b")).toBe("a * b");
    expect(settleTail("see [the spec")).toBe("see [the spec");
    expect(settleTail("2 * 3 = 6 and x*y")).toBe("2 * 3 = 6 and x*y");
    expect(settleTail("every *.ts file")).toBe("every *.ts file");
  });

  it("draws a table from its header's first cell", () => {
    expect(settleTail("| a | b")).toBe("| a | b\n| --- | --- |");
    expect(settleTail("| a | b |\n")).toBe("| a | b |\n| --- | --- |\n");
    expect(settleTail("| a | b |\n| --- | -")).toBe("| a | b |\n| --- | --- |");
    expect(settleTail("| a | b |\n|")).toBe("| a | b |\n| --- | --- |\n");
    expect(settleTail("| a | b |\n| --- | --- |\n| 1 | **x")).toBe(
      "| a | b |\n| --- | --- |\n| 1 | **x**",
    );
    const html = render("| 항목 | 지금 |\n| --- | -", true);
    expect(html).toContain("<th>항목</th><th>지금</th>");
    expect(html).not.toContain("|");
    // Two lines of bars that are no table stay text.
    expect(settleTail("| a | b |\nnot a table")).toBe("| a | b |\nnot a table");
  });

  it("leaves code as written and hides a closing fence that is still arriving", () => {
    expect(settleTail("```ts\nconst a = **b")).toBe("```ts\nconst a = **b");
    expect(settleTail("1. step\n   ```bash\n   npm **i")).toBe("1. step\n   ```bash\n   npm **i");
    expect(settleTail("```ts\nconst a = 1;\n``")).toBe("```ts\nconst a = 1;\n");
    // A fence may open right after a list marker, and one in a quote closes in the quote.
    expect(settleTail("- ```bash\n  npm **i")).toBe("- ```bash\n  npm **i");
    expect(settleTail("* ~~~~text **x")).toBe("* ~~~~text **x");
    expect(settleTail("> ```\n> code\n> ```\n> then **bold")).toBe(
      "> ```\n> code\n> ```\n> then **bold**",
    );
    expect(render("```ts\nconst a = 1;\n``", true)).toBe(
      '<div><div data-filled=""><pre data-language="ts"><code>const a = 1;</code></pre></div></div>',
    );
  });

  it("reads only the last block, and only its last piece of inline text", () => {
    // Blocks above the last one stay as written, whatever they left open.
    expect(settleTail("**open above\n\nlast *one")).toBe("**open above\n\nlast *one*");
    expect(settleTail("```ts\nconst a = 1;\n\nconst b = 2;\n```\nthen **bold")).toBe(
      "```ts\nconst a = 1;\n\nconst b = 2;\n```\nthen **bold**",
    );
    // A paragraph's emphasis may run over its line breaks; a list item's ends with the item.
    expect(settleTail("a **bold\nrun over lines")).toBe("a **bold\nrun over lines**");
    expect(settleTail("- **open item\n- next `co")).toBe("- **open item\n- next `co`");
    // A line of spaces is still arriving nothing.
    expect(settleTail("text\n  ")).toBe("text\n  ");
    expect(settleTail("")).toBe("");
    // A long block costs its last lines: marks left open far above stay as written.
    const long = `**far above\n${"line\n".repeat(20)}last *one`;
    expect(settleTail(long)).toBe(`${long}*`);
  });

  it("changes nothing in a text whose syntax is closed", () => {
    for (let end = 0; end < reply.length; end += 97) {
      const cut = reply.lastIndexOf("\n\n", end);
      if (cut > 0) expect(settleTail(reply.slice(0, cut + 2))).toBe(reply.slice(0, cut + 2));
    }
  });
});

describe("a message's blocks", () => {
  const shape = (blocks: readonly { type: string; raw: string }[]) =>
    blocks.map((block) => `${block.type}:${block.raw.trim()}`);

  it("reads a streamed reply to the same blocks as the whole text read at once", () => {
    const whole = shape(new BlockSplitter().split(reply, false).blocks);
    for (const step of [1, 7, 23]) {
      const splitter = new BlockSplitter();
      for (let end = step; end < reply.length; end += step)
        splitter.split(reply.slice(0, end), true);
      expect(shape(splitter.split(reply, false).blocks)).toEqual(whole);
    }
    // And cut as a provider sends it.
    const splitter = new BlockSplitter();
    let text = "";
    for (const piece of pieces(reply, 7)) {
      text += piece.text;
      splitter.split(text, true);
    }
    expect(shape(splitter.split(reply, false).blocks)).toEqual(whole);
  });

  it("keeps every closed block as it was and reads only the last one again", () => {
    const splitter = new BlockSplitter();
    let before = splitter.split("", true);
    for (let end = 5; end <= reply.length; end += 5) {
      const after = splitter.split(reply.slice(0, end), true);
      expect(after.kept).toBeGreaterThanOrEqual(before.kept);
      // Only the last block is still open.
      expect(after.blocks.length - after.kept).toBeLessThanOrEqual(1);
      for (let index = 0; index < before.kept; index += 1)
        expect(after.blocks[index]).toBe(before.blocks[index]);
      before = after;
    }
    expect(before.kept).toBeGreaterThan(40);
  });

  it("keeps a list open while a line may still become its next item", () => {
    const splitter = new BlockSplitter();
    splitter.split("1. one\n2. two\n\n3", true);
    const whole = shape(new BlockSplitter().split("1. one\n2. two\n\n3. three\n", false).blocks);
    expect(shape(splitter.split("1. one\n2. two\n\n3. three\n", false).blocks)).toEqual(whole);
    expect(whole).toHaveLength(1);
  });

  it("starts over when the text is not the last one grown", () => {
    const splitter = new BlockSplitter();
    splitter.split("# One\n\nfirst\n\nsecond", true);
    expect(shape(splitter.split("# Two\n\nother", false).blocks)).toEqual([
      "heading:# Two",
      "paragraph:other",
    ]);
  });

  it("reads a reply whole once it stops streaming, so a link defined later resolves", () => {
    const splitter = new BlockSplitter();
    const source = "Read [the spec][spec] first.\n\nThen go.\n\n[spec]: https://example.com/spec\n";
    let streamed = splitter.split("", true);
    for (let end = 1; end <= source.length; end += 1)
      streamed = splitter.split(source.slice(0, end), true);
    // The first block was kept before its link was defined.
    expect(JSON.stringify(streamed.blocks[0])).not.toContain("https://example.com/spec");
    const finished = splitter.split(source, false);
    expect(JSON.stringify(finished.blocks[0])).toContain("https://example.com/spec");
    expect(shape(finished.blocks)).toEqual(shape(new BlockSplitter().split(source, false).blocks));
    // A definition whose title arrives on its next line leaves no paragraph behind.
    const titled = '[a]: /url\n"Title"\n\nSee [a].\n';
    const second = new BlockSplitter();
    for (let end = 1; end <= titled.length; end += 1) second.split(titled.slice(0, end), true);
    expect(shape(second.split(titled, false).blocks)).toEqual(
      shape(new BlockSplitter().split(titled, false).blocks),
    );
  });

  it("resolves a link defined in an earlier block", () => {
    const splitter = new BlockSplitter();
    const source = "[spec]: https://example.com/spec\n\nRead [the spec][spec] first.\n\nThen go.";
    for (let end = 1; end < source.length; end += 1) splitter.split(source.slice(0, end), true);
    const [paragraph] = splitter.split(source, false).blocks;
    expect(JSON.stringify(paragraph)).toContain("https://example.com/spec");
  });
});

describe("Markdown that streams", () => {
  it("draws the final text the same whether it streamed or not", () => {
    expect(render(reply, true)).toBe(render(reply, false));
  });
});
