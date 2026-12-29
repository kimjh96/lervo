import type { Choices, ConversationItem } from "@lervo/session-host-contract";
import { createElement, type ReactNode } from "react";
import { prerender } from "react-dom/static";
import { IntlProvider } from "react-intl";
import { beforeAll, describe, expect, it } from "vitest";

import { questionThreads } from "../src/features/conversation/model/question-fates";
import { QuestionDock } from "../src/features/conversation/view/QuestionDock/QuestionDock";
import {
  QuestionAnswers,
  Questions,
  rowQuestion,
  RowQuestionProvider,
  type QuestionsView,
} from "../src/features/conversation/view/questions-context";
import { ConversationItemView } from "../src/features/conversation/view/ConversationItemView/ConversationItemView";
import { messagesFor, withMessages } from "../src/i18n/catalog";

beforeAll(() => withMessages("conversation", () => Promise.resolve()));

const question = (choices: Choices, itemId = "i1"): ConversationItem => ({
  kind: "question",
  itemId,
  createdAtMs: 1,
  state: "complete",
  text: choices.questions[0]?.question ?? "",
  choices,
});

/** The view the conversation gives its rows and its card over `items`. */
function viewOf(items: readonly ConversationItem[]): QuestionsView {
  const threads = questionThreads(items, true);
  return {
    threads,
    askerOf: () => null,
    shown: threads.waiting[0]?.itemId ?? null,
    show: () => undefined,
    reveal: () => undefined,
    focus: { seq: 0, to: "options" as const },
  };
}

/** What `node` shows over `items` once the Markdown renderers have loaded. */
async function render(items: readonly ConversationItem[], node: ReactNode): Promise<string> {
  const { prelude } = await prerender(
    createElement(
      IntlProvider,
      { locale: "en", messages: messagesFor("en") },
      createElement(
        QuestionAnswers,
        { value: () => Promise.resolve() },
        createElement(Questions, { value: viewOf(items) }, node),
      ),
    ),
  );
  const html = await new Response(prelude).text();
  // React marks each loaded boundary and each text join with a comment.
  return html.replaceAll(/<!--[^>]*-->/gu, "").replaceAll("&quot;", '"');
}

/** What the row of `item` shows over `items`. */
const row = (items: readonly ConversationItem[], item: ConversationItem) =>
  render(
    items,
    createElement(
      RowQuestionProvider,
      { value: rowQuestion(viewOf(items), item.itemId) },
      createElement(ConversationItemView, { item }),
    ),
  );

/** The card above the reply card for one waiting question. */
const card = (choices: Choices) => render([question(choices)], createElement(QuestionDock));

const one = (fields: Partial<Choices["questions"][number]>): Choices => ({
  requestId: "req_1",
  questions: [
    { question: "어느 쪽인가요?", header: "", multiSelect: false, options: [], ...fields },
  ],
});

describe("the card above the reply card and the agent's Markdown", () => {
  it("shows the question's Markdown as the agent's text does", async () => {
    // The owner's case of 2026-11-30.
    const html = await card(
      one({
        question: '**"NC 받기는 아직 준비 중이에요"**를 그대로 써도 될까요?',
        options: [{ label: "그대로", description: "" }],
      }),
    );
    expect(html).toContain('<strong>"NC 받기는 아직 준비 중이에요"</strong>를 그대로 써도 될까요?');
    expect(html).not.toContain("*");
  });

  it("shows an option's label in one weight, with code and without symbols", async () => {
    const html = await card(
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

  it("shows an option's description with its emphasis and code, and a link as its text", async () => {
    const html = await card(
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
    const html = await card(
      one({
        question: "**굵은** 질문",
        header: "*머리*",
        options: [{ label: "A", description: "" }],
      }),
    );
    const group = /<div role="radiogroup"[^>]*>/u.exec(html)?.[0] ?? "";
    expect(group).not.toContain("aria-label=");
    const named = /aria-labelledby="([^"]+)"/u.exec(group)?.[1] ?? "";
    expect(html).toContain(`<div id="${named}" class=`);
    expect(html.slice(html.indexOf(`<div id="${named}"`))).toContain("<strong>굵은</strong> 질문");
    // One question shows no steps, so its header does not show.
    expect(html).not.toContain("머리");
  });

  it("shows one of several questions at a time, with their headers as steps", async () => {
    const html = await card({
      requestId: "req_1",
      questions: [
        { question: "하나", header: "**색**", multiSelect: false },
        { question: "둘", header: "", multiSelect: true },
      ].map((asked) => ({ ...asked, options: [{ label: "A", description: "" }] })),
    });
    expect(html).toContain('aria-current="step"');
    expect(html).toMatch(/>색<\/button>/u);
    expect(html).toMatch(/>2<\/button>/u);
    expect(html).toContain("<p>하나</p>");
    expect(html).not.toContain("<p>둘</p>");
    expect(html).toContain(">Next<");
    expect(html).not.toContain("Send answers");
    expect(html).not.toContain("*");
  });

  it("names each asker in a tab with how many questions it asks, and how long ago", async () => {
    const asked = one({ options: [{ label: "A", description: "" }] });
    const html = await render(
      [question(asked, "ses_sena:i1"), question(asked, "i2")],
      createElement(QuestionDock),
    );
    expect(html.match(/role="tab"/gu)).toHaveLength(2);
    expect(html).toContain('aria-selected="true"');
    expect(html).toMatch(/Asked [\d,]+ days? ago/u);
    // One question sends one answer.
    expect(html).toMatch(/>Send answer</u);
  });
});

describe("where the questions were asked, and the answer", () => {
  const asked: Choices = {
    requestId: "req_1",
    questions: [
      { question: "When?", header: "Release", multiSelect: false, options: [] },
      { question: "What?", header: "Notes", multiSelect: true, options: [] },
    ],
  };

  it("keeps one line where the questions wait", async () => {
    const items = [question(asked)];
    const html = await row(items, items[0]!);
    expect(html).toContain("2 questions · Answer below");
    expect(html).not.toContain("When?");
  });

  it("shows a late answer beside its questions' headers, quoting whom it answers", async () => {
    const answer: ConversationItem = {
      kind: "user_message",
      itemId: "ses_yuna:i3",
      createdAtMs: 7_200_001,
      state: "complete",
      text: "After #1163\nCLI, ADE",
    };
    const other: ConversationItem = {
      kind: "agent_message",
      itemId: "i2",
      createdAtMs: 5,
      state: "complete",
      text: "Merged.",
    };
    const items = [question(asked, "ses_yuna:i1"), other, answer];
    const line = await row(items, items[0]!);
    expect(line).toContain("Answered 2 hours later");
    expect(line).toContain("Show answer");
    const bubble = await row(items, answer);
    expect(bubble).toContain("Answers to Agent · asked 2 hours earlier");
    expect(bubble).toMatch(/<dt[^>]*>Release<\/dt><dd[^>]*>After #1163<\/dd>/u);
    expect(bubble).toMatch(/<dt[^>]*>Notes<\/dt><dd[^>]*>CLI, ADE<\/dd>/u);
  });

  it("says when the agent withdrew its questions", async () => {
    const items: ConversationItem[] = [
      question(asked),
      {
        kind: "agent_message",
        itemId: "i2",
        createdAtMs: 2,
        state: "complete",
        text: "Never mind.",
      },
    ];
    const html = await row(items, items[0]!);
    expect(html).toContain("Agent withdrew the questions");
  });
});
