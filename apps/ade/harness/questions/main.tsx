// The questions harness's page (Lervo ADE sessions, "Questions"; approved mockup "B", pli_bfbc69c6).
// It mounts the real conversation pane over the real stores: the virtualized conversation of a room
// with joined agents, the working line, the card that holds the agents' waiting questions, and the
// reply card, beside a sidebar of conversations with the needs-you dot. A driver shows each scene
// of the mockup in light and dark, answers through the card, and captures it:
// `scripts/shoot-questions.mjs` drives it in WebKit through `__questions`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { ConversationItem } from "@lervo/session-host-contract";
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
import { outboxFor } from "../../src/features/conversation/model/outboxes";
import { useRoomStore } from "../../src/features/conversation/model/room-store";
import type { ReplyOutcome } from "../../src/features/conversation/model/reply-sending";
import { LEAD_LANE } from "../../src/features/conversation/model/questions";
import type { ConversationSource } from "../../src/features/conversation/model/source";
import type { LineAgent } from "../../src/features/conversation/model/working-line";
import { ConversationPane } from "../../src/features/conversation/view/ConversationPane";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
import { RequestFailure } from "../../src/ports";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";
import { pictured, readImage } from "./message-images";
import { noPageScrolls } from "../page-scrolls";
import { keptWithin } from "./kept-images";
import { FILES, IMAGES, replyCard } from "./reply-card";
import { AGENTS, asked, lanesOf, NOW, owner, said, type Scene, YUNA } from "./scenes";

/** The words the harness shows outside the conversation; a harness has no catalog of its own. */
const TITLE = "Batch release";
const NEEDS_YOU = "Needs you";
const CONVERSATIONS = [TITLE, "Owner questions", "ADE audit", "README rewrite", "Agent choice UI"];

const windowOf = (items: ConversationItem[]) => ({ items, hasEarlier: false, hasLater: false });

/** A conversation source that holds the scene's items and sends nothing. */
const SOURCE: ConversationSource = {
  open: () => Promise.resolve(),
  close: () => undefined,
  checkMessage: () => Promise.resolve(replyCard.outcome()),
  interrupt: () => Promise.resolve(),
  readImage,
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

const KNOWN = {
  files: FILES,
  images: IMAGES,
  pageScrolls: noPageScrolls,
  /** Asked at each read, since a scene may start the card with other drafts. */
  get drafts() {
    return replyCard.drafts();
  },
};
const ADAPTERS = new Proxy(KNOWN as object, {
  get: (known, key) => (Reflect.get(known, key) as unknown) ?? quiet,
}) as Adapters;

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

/** The key the scene's reply card keeps its draft and its replies under. */
const DRAFT_KEY = "harness";

let shownScene: Scene = "B";
let shownTheme: "light" | "dark" = "light";
/** Counts the app's starts: each mounts the conversation afresh. */
let starts = 0;
/** The core's code of a last reply it could not route, until a scene shows again. */
let unrouted: string | null = null;

/** Shows a scene in a theme. */
function show(scene: Scene, theme: "light" | "dark"): void {
  shownScene = scene;
  shownTheme = theme;
  unrouted = null;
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
                  draftKey={DRAFT_KEY}
                  acceptsImages
                  readsMessages
                  unrouted={unrouted}
                  onSend={(text, images, _numbering, handing) =>
                    replyCard.take(text, images.length, handing)
                  }
                  onStop={replyCard.onStop()}
                  queuedSince={replyCard.queuedSince()}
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

/** The lead and Sena each received a message with an image, which only their own sessions keep. */
function picture(): void {
  const lead = useConversationStore.getState().window.items;
  const { members } = useRoomStore.getState();
  const sena = members.ses_sena!;
  const forSena = pictured("ses_sena", Date.now(), "Sena, this one is for you.");
  useConversationStore.setState({
    window: windowOf([...lead, pictured(LEAD_LANE, Date.now(), "Yuna, this one is for you.")]),
  });
  useRoomStore.setState({
    members: {
      ...members,
      ses_sena: { ...sena, window: windowOf([...sena.window.items, forSena]) },
    },
  });
}

/** The core could not route the last reply, so it went to the lead alone. */
function unroute(code: string): void {
  unrouted = code;
  render([]);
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
      /** A first instruction to these agents, of whom only the first could join. */
      joinFails: (agentIds: readonly string[]) => void;
      land: typeof land;
      picture: typeof picture;
      restart: typeof restart;
      restartUnshown: typeof replyCard.restart;
      unroute: typeof unroute;
      keptWithin: typeof keptWithin;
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
  joinFails: (agentIds) =>
    outboxFor(replyCard.drafts(), DRAFT_KEY).takeOver({
      text: "Ship it once.",
      images: [],
      to: agentIds,
      has: agentIds.slice(0, 1),
      failure: new RequestFailure("application_timeout"),
    }),
  land,
  picture,
  restart,
  /** What `restart` does before the card is there, for a page that shows its scene next. */
  restartUnshown: replyCard.restart,
  unroute,
  keptWithin,
};
