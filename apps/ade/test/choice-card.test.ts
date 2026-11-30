import type { Choices, ConversationItem } from "@lervo/session-host-contract";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import {
  OpenQuestions,
  QuestionAnswers,
} from "../src/features/conversation/view/questions-context";
import { ConversationItemView } from "../src/features/conversation/view/renderers";
import { answersOf, toggled } from "../src/features/conversation/model/questions";
import { messagesFor } from "../src/i18n/catalog";

const question = (choices: Choices): ConversationItem => ({
  kind: "question",
  itemId: "i1",
  createdAtMs: 1,
  state: "complete",
  text: choices.questions[0]?.question ?? "",
  choices,
});

/** The open question as the conversation shows it once the Markdown renderers have loaded. */
async function render(choices: Choices): Promise<string> {
  const { prelude } = await prerender(
    createElement(
      IntlProvider,
      { locale: "en", messages: messagesFor("en") },
      createElement(
        QuestionAnswers,
        { answer: () => Promise.resolve() },
        createElement(
          OpenQuestions,
          { open: new Set(["i1"]) },
          createElement(ConversationItemView, { item: question(choices) }),
        ),
      ),
    ),
  );
  const html = await new Response(prelude).text();
  // React marks each loaded boundary and each text join with a comment.
  return html.replaceAll(/<!--[^>]*-->/gu, "").replaceAll("&quot;", '"');
}

const one = (fields: Partial<Choices["questions"][number]>): Choices => ({
  requestId: "req_1",
  questions: [
    { question: "어느 쪽인가요?", header: "", multiSelect: false, options: [], ...fields },
  ],
});

describe("a question's card and the agent's Markdown", () => {
  it("shows the question's Markdown as the agent's text does", async () => {
    // The owner's case of 2026-11-30.
    const html = await render(
      one({
        question: '**"NC 받기는 아직 준비 중이에요"**를 그대로 써도 될까요?',
        options: [{ label: "그대로", description: "" }],
      }),
    );
    expect(html).toContain('<strong>"NC 받기는 아직 준비 중이에요"</strong>를 그대로 써도 될까요?');
    expect(html).not.toContain("*");
  });

  it("shows an option's label in one weight, with code and without symbols", async () => {
    const html = await render(
      one({
        options: [
          { label: '**"그대로"**를 쓰기', description: "" },
          { label: "`pnpm test` 실행", description: "" },
          { label: "*기울임*과 ~~취소~~와 [문서](https://example.com)", description: "" },
          { label: "# 1안 - 그대로", description: "" },
        ],
      }),
    );
    expect(html).toContain('"그대로"를 쓰기</span>');
    expect(html).toMatch(/<code class="[^"]*">pnpm test<\/code> 실행/u);
    expect(html).toContain("기울임과 취소와 문서</span>");
    // A label is one line, so what would open a block stays text.
    expect(html).toContain("# 1안 - 그대로");
    expect(html).not.toMatch(/<(?:strong|em|del)>/u);
    expect(html).not.toMatch(/[*~`]|example\.com/u);
  });

  it("answers with the label and the question as the agent wrote them", async () => {
    const choices = one({
      question: "**어느** 쪽인가요?",
      options: [{ label: '**"그대로"**를 쓰기', description: "" }],
    });
    const html = await render(choices);
    expect(html).toContain('"그대로"를 쓰기</span>');
    expect(html).not.toContain("*");
    // The card hands the label it was given to the choice, never the text it shows.
    const chosen = new Map([[0, toggled([], '**"그대로"**를 쓰기', false)]]);
    expect(answersOf(choices, chosen)).toEqual({ "**어느** 쪽인가요?": '**"그대로"**를 쓰기' });
  });

  it("shows an option's description with its emphasis and code, and a link as its text", async () => {
    const html = await render(
      one({
        options: [
          {
            label: "A",
            description:
              '**"준비 중"**을 *그대로* 두고 `config.json`은 ~~지우고~~ [문서](https://example.com)를 봅니다',
          },
        ],
      }),
    );
    expect(html).toContain('<strong>"준비 중"</strong>을 <em>그대로</em> 두고 ');
    expect(html).toMatch(
      /<code class="[^"]*">config\.json<\/code>은 <del>지우고<\/del> 문서를 봅니다/u,
    );
    expect(html).not.toMatch(/[*~`]|example\.com/u);
  });

  it("names the options by the question as it shows, never by its symbols", async () => {
    const html = await render(
      one({
        question: "**굵은** 질문",
        header: "*머리*",
        options: [{ label: "A", description: "" }],
      }),
    );
    const group = /<div role="radiogroup"[^>]*>/u.exec(html)?.[0] ?? "";
    expect(group).not.toContain("aria-label=");
    const named = /aria-labelledby="([^"]+)"/u.exec(group)?.[1] ?? "";
    // One question shows no header, so its text names the options.
    expect(html).toContain(`<div id="${named}" class=`);
    expect(html.slice(html.indexOf(`<div id="${named}"`))).toContain("<strong>굵은</strong> 질문");
    expect(html).not.toContain("머리");
  });

  it("shows several questions' headers without symbols and names the options by them", async () => {
    const html = await render({
      requestId: "req_1",
      questions: [
        { question: "하나", header: "**색**", multiSelect: false },
        { question: "둘", header: "", multiSelect: true },
      ].map((asked) => ({ ...asked, options: [{ label: "A", description: "" }] })),
    });
    const header = /<p id="([^"]+)" class="[^"]*">색<\/p>/u.exec(html)?.[1];
    expect(header).toBeDefined();
    expect(html).toContain(`<div role="radiogroup" aria-labelledby="${header}"`);
    // A question without a header is named by its text.
    const asked =
      /<div id="([^"]+)" class="[^"]*"><div class="[^"]*"><div class="[^"]*"><p>둘/u.exec(
        html,
      )?.[1];
    expect(asked).toBeDefined();
    expect(html).toContain(`<div role="group" aria-labelledby="${asked}"`);
    expect(html).not.toContain("*");
  });
});
