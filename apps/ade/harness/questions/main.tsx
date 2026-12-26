// The questions harness's page (Lervo ADE sessions, "Questions"; approved mockup "B", pli_bfbc69c6).
// It mounts the real conversation pane over the real stores: the virtualized conversation of a room
// with joined agents, the working line, the card that holds the agents' waiting questions, and the
// reply card, beside a sidebar of conversations with the needs-you dot. A driver shows each scene
// of the mockup in light and dark, answers through the card, and captures it:
// `scripts/shoot-questions.mjs` drives it in WebKit through `__questions`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { AgentSummary, Choices, ConversationItem } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import { ListRow, PaneHeader, startMotionsOnTheirFrame, StatusDot } from "@lervo/ui";
import "../../src/app/global.css";
import "@lervo/ui/motion.css";
import frame from "../../src/app/Frame.module.css";
import { MainView } from "../../src/app/MainView";
import { useAgentStore } from "../../src/features/agents";
import { useConversationStore } from "../../src/features/conversation/model/store";
import { useRoomStore } from "../../src/features/conversation/model/room-store";
import type { ReplyOutcome } from "../../src/features/conversation/model/reply-sending";
import type { ConversationSource } from "../../src/features/conversation/model/source";
import type { LineAgent } from "../../src/features/conversation/model/working-line";
import { ConversationPane } from "../../src/features/conversation/view/ConversationPane";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";
import { FILES, IMAGES, replyCard } from "./reply-card";

/** The words the harness shows outside the conversation; a harness has no catalog of its own. */
const TITLE = "Batch release";
const NEEDS_YOU = "Needs you";
const CONVERSATIONS = [TITLE, "Owner questions", "ADE audit", "README rewrite", "Agent choice UI"];

const HOUR = 3_600_000;
const NOW = Date.now();

const agent = (agentId: string, displayName: string, roleName: string): AgentSummary => ({
  agentId,
  displayName,
  roleId: "builtin:product-owner",
  roleName,
  status: "active",
  origin: "team",
  revision: 1,
  mark: null,
});

const AGENTS = [
  agent("agt_yuna", "Yuna", "Product Owner"),
  agent("agt_eren", "Eren", "ADE Engineer"),
  agent("agt_sena", "Sena", "Release and Host Operations"),
];

let order = 0;
const at = (ms: number) => ({
  itemId: `i${(order += 1)}`,
  createdAtMs: ms,
  state: "complete" as const,
});
const said = (ms: number, text: string): ConversationItem => ({
  kind: "agent_message",
  ...at(ms),
  text,
});
const owner = (ms: number, text: string): ConversationItem => ({
  kind: "user_message",
  ...at(ms),
  text,
});
const asked = (ms: number, choices: Choices): ConversationItem => ({
  kind: "question",
  ...at(ms),
  text: choices.questions.map((each) => each.question).join("\n"),
  choices,
});

const YUNA: Choices = {
  requestId: "req_yuna",
  questions: [
    {
      question: "묶음 출시를 언제 할까요?",
      header: "Release",
      multiSelect: false,
      options: [
        { label: "지금 바로", description: "남은 PR 없이 지금 main으로 내요" },
        { label: "#1163 머지 뒤", description: "10분쯤 뒤예요" },
        { label: "내일 아침", description: "오늘 밤 머지를 다 모아서 내요" },
      ],
    },
    {
      question: "재시작은 언제가 좋으세요?",
      header: "Restart",
      multiSelect: false,
      options: [
        { label: "출시 직후", description: "진행 중인 차례가 멈춰요" },
        { label: "에이전트 차례가 끝난 뒤", description: "멈추는 차례가 없어요" },
        { label: "제가 직접 누를게요", description: "사이드바의 Restart를 쓰세요" },
      ],
    },
    {
      question: "출시 노트에 무엇을 넣을까요? 여러 개 골라도 돼요.",
      header: "Notes",
      multiSelect: true,
      options: [
        { label: "CLI 변경", description: "" },
        { label: "ADE 변경", description: "" },
        { label: "알려진 문제", description: "" },
      ],
    },
  ],
};

const SENA: Choices = {
  requestId: "req_sena",
  questions: [
    {
      question: "출시하고 나서 재시작 안내를 어디로 보낼까요?",
      header: "Notice",
      multiSelect: false,
      options: [
        { label: "이 대화", description: "" },
        { label: "Owner questions", description: "" },
      ],
    },
  ],
};

type Scene = "B" | "L1" | "L2" | "L3";

interface Lanes {
  lead: ConversationItem[];
  eren: ConversationItem[];
  sena: ConversationItem[];
}

/** Each scene's sessions, as the mockup draws them. */
function lanesOf(scene: Scene): Lanes {
  order = 0;
  const start = scene === "B" ? NOW - 10 * 60_000 : NOW - 2 * HOUR - 10 * 60_000;
  const lanes: Lanes = {
    eren: [said(start, "#1163 검사가 거의 끝났어요. 초록이 되면 바로 합칠게요.")],
    sena: [
      said(
        start + 30_000,
        "출시 준비 PR은 main 검사가 통과하면 저절로 열려요. 열리면 알려드릴게요.",
      ),
    ],
    lead: [
      owner(start + 60_000, "좋아. 남은 PR 다 넣고 한 번에 내자."),
      said(
        start + 90_000,
        "네, 남은 PR은 #1163, #1156, #1102 세 개예요. 셋 다 리뷰는 끝났고 검사만 남았어요.\n\n#1102는 #1098 위에 있어서 마지막에 합쳐요.",
      ),
    ],
  };
  lanes.eren.push(said(start + 120_000, '#1163은 표의 "창" 줄까지 고쳐서 다시 올렸어요.'));
  lanes.sena.push(said(start + 150_000, "출시하고 나서 재시작 안내를 어디로 보낼까요?"));
  lanes.sena.push(asked(start + 151_000, SENA));
  if (scene !== "B") lanes.sena.push(owner(start + 160_000, "이 대화"));
  lanes.lead.push(said(start + 180_000, "출시 전에 세 가지만 정해 주세요."));
  lanes.lead.push(asked(start + 181_000, YUNA));
  if (scene === "B") return lanes;
  const later = start + 181_000;
  lanes.eren.push(said(later + 20 * 60_000, "#1163 합쳤어요(`eed4134`)."));
  lanes.sena.push(
    said(later + 25 * 60_000, "main 검사가 돌고 있어요. 끝나면 출시 준비 PR이 열려요."),
  );
  if (scene === "L2") {
    lanes.lead.push(
      owner(
        later + 2 * HOUR + 60_000,
        "#1163 머지 뒤\nSena가 알려 주면 제가 누를게요\nCLI 변경, ADE 변경",
      ),
    );
    lanes.lead.push(
      said(
        later + 2 * HOUR + 90_000,
        "고마워요. #1163이 들어갔으니 main 검사가 끝나는 대로 낼게요.",
      ),
    );
  }
  if (scene === "L3")
    lanes.lead.push(
      said(
        later + 2 * HOUR,
        "#1163까지 다 들어와서 남은 걸 기다릴 필요가 없어졌어요. 질문은 거둘게요. 재시작은 출시 뒤에 따로 여쭐게요.",
      ),
    );
  return lanes;
}

const windowOf = (items: ConversationItem[]) => ({ items, hasEarlier: false, hasLater: false });

/** A conversation source that holds the scene's items and sends nothing. */
const SOURCE: ConversationSource = {
  open: () => Promise.resolve(),
  close: () => undefined,
  send: (text: string, images: readonly unknown[]) => replyCard.take(text, images.length),
  checkMessage: () => Promise.resolve(replyCard.outcome()),
  interrupt: () => Promise.resolve(),
  readImage: () => Promise.reject(new Error("no images")),
  readMessage: () => Promise.reject(new Error("no messages")),
  loadEarlier: () => Promise.resolve(),
  retryEarlier: () => Promise.resolve(),
  loadLater: () => Promise.resolve(),
  readerAtLiveEnd: () => undefined,
  showLatest: () => Promise.resolve(true),
} as unknown as ConversationSource;

/**
 * Adapters that do nothing beside the reply card's own: the harness sends nothing anywhere. Each
 * call answers an empty string, which resolves as a promise does.
 */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});

const ADAPTERS = new Proxy({} as Adapters, {
  get: (_target, key) =>
    key === "files"
      ? FILES
      : key === "images"
        ? IMAGES
        : key === "drafts"
          ? replyCard.drafts()
          : quiet,
});

/** The answers the card sent, for the driver to read. */
const sent: { itemId: string; answers: Readonly<Record<string, string>> }[] = [];

await withMessages("conversation", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });
startMotionsOnTheirFrame(document);
const root = createRoot(document.getElementById("root")!);
document.documentElement.dataset.material = "opaque";

function needs(agentId: string, name: string, lead: boolean): LineAgent {
  const words = intl.formatMessage({ id: "conversation.working.needsYou" });
  return {
    agentId,
    name,
    lead,
    needsYou: true,
    retrying: false,
    activity: words,
    startedAtMs: null,
  };
}

let shownScene: Scene = "B";
let shownTheme: "light" | "dark" = "light";
/** Counts the app's starts: each mounts the conversation afresh. */
let starts = 0;

/** Shows a scene in a theme. */
function show(scene: Scene, theme: "light" | "dark"): void {
  shownScene = scene;
  shownTheme = theme;
  document.documentElement.dataset.theme = theme;
  const lanes = lanesOf(scene);
  useAgentStore.setState({ agents: AGENTS, loaded: true });
  useConversationStore.setState({
    sessionId: "ses_yuna",
    window: windowOf(lanes.lead),
    arrived: new Set(),
    grownAt: {},
  });
  useRoomStore.setState({
    leadAgentId: "agt_yuna",
    members: {
      ses_eren: { agentId: "agt_eren", sessionId: "ses_eren", window: windowOf(lanes.eren) },
      ses_sena: { agentId: "agt_sena", sessionId: "ses_sena", window: windowOf(lanes.sena) },
    },
    arrived: new Set(),
  });
  const line =
    scene === "B"
      ? [needs("agt_yuna", "Yuna", true), needs("agt_sena", "Sena", false)]
      : scene === "L1"
        ? [needs("agt_yuna", "Yuna", true)]
        : [];
  render(line);
}

/** Renders the shown scene with the agents its working line holds. */
function render(line: readonly LineAgent[]): void {
  const scene = shownScene;
  const theme = shownTheme;
  const waiting = scene === "B" || scene === "L1";
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={ADAPTERS}>
          <div className={frame.frame}>
            <nav className={frame.sidebar} style={{ paddingBlockStart: "var(--space-48)" }}>
              {CONVERSATIONS.map((title, index) => (
                <ListRow
                  key={title}
                  current={index === 0}
                  label={title}
                  trailing={
                    (index === 0 && waiting) || index === 1 ? (
                      <StatusDot label={NEEDS_YOU} />
                    ) : undefined
                  }
                />
              ))}
            </nav>
            <main className={frame.content}>
              <MainView background="native">
                <PaneHeader title={TITLE} />
                <ConversationPane
                  key={`${scene}-${theme}-${starts}`}
                  source={SOURCE}
                  line={line}
                  continues={false}
                  draftKey="harness"
                  acceptsImages
                  readsMessages
                  onStop={replyCard.onStop()}
                  onAnswer={(itemId, _questionId, answers) => {
                    sent.push({ itemId, answers });
                    return Promise.resolve();
                  }}
                />
              </MainView>
            </main>
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}

/** Withdraws or answers Yuna's waiting questions live, as the session would, for motion frames. */
function settle(how: "answer" | "withdraw"): void {
  const lead = useConversationStore.getState().window.items;
  const last = lead.at(-1)?.createdAtMs ?? NOW;
  const next =
    how === "answer"
      ? owner(last + 1000, "#1163 머지 뒤\nSena가 알려 주면 제가 누를게요\nCLI 변경, ADE 변경")
      : said(last + 1000, "질문은 거둘게요.");
  useConversationStore.setState({
    window: windowOf([...lead, { ...next, itemId: `live_${lead.length}` }]),
    arrived: new Set([`live_${lead.length}`]),
  });
  // The session works again once it has the answer, as its status says; Sena still waits.
  render(
    how === "answer"
      ? [
          {
            ...needs("agt_yuna", "Yuna", true),
            needsYou: false,
            activity: "Writing a reply",
          },
          needs("agt_sena", "Sena", false),
        ]
      : [needs("agt_sena", "Sena", false)],
  );
}

/** Yuna asks her questions again, live, as a new turn would. */
function ask(): void {
  const lead = useConversationStore.getState().window.items;
  const last = lead.at(-1)?.createdAtMs ?? NOW;
  const again = { ...asked(last + 1000, YUNA), itemId: `live_${lead.length}` };
  useConversationStore.setState({
    window: windowOf([...lead, again]),
    arrived: new Set([again.itemId]),
  });
}

/** The session's own copy of the last reply arrives, live. */
function land(): void {
  const lead = useConversationStore.getState().window.items;
  const copy = {
    ...owner(Date.now(), replyCard.replies.at(-1)?.text ?? ""),
    itemId: `live_${lead.length}`,
  };
  useConversationStore.setState({
    window: windowOf([...lead, copy]),
    arrived: new Set([copy.itemId]),
  });
}

/** The app ends with a reply on its way and starts again in the same conversation. */
function restart(outcome: ReplyOutcome): void {
  replyCard.restart(outcome);
  starts += 1;
  render([]);
}

(
  globalThis as {
    __questions?: {
      show: typeof show;
      settle: typeof settle;
      ask: typeof ask;
      sent: typeof sent;
      replies: typeof replyCard.replies;
      stops: typeof replyCard.stops;
      stoppable: (can: boolean) => void;
      drop: typeof replyCard.drop;
      hold: typeof replyCard.hold;
      answer: typeof replyCard.answer;
      refuse: typeof replyCard.refuse;
      land: typeof land;
      restart: typeof restart;
    };
  }
).__questions = {
  show,
  settle,
  ask,
  sent,
  replies: replyCard.replies,
  stops: replyCard.stops,
  stoppable: (can) => {
    replyCard.setStoppable(can);
    render([]);
  },
  drop: replyCard.drop,
  hold: replyCard.hold,
  answer: replyCard.answer,
  refuse: replyCard.refuse,
  land,
  restart,
};
