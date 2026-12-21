// The layout harness's page (Lervo ADE rooms, "The working line"). It mounts the real working line
// as wide as the window, so a driver can widen the window, press the line, and change what its
// agents do, and it shows an unsure message to open and fold, tool lines at a given width, the
// sidebar footer's notice line and its lazy detail (`notice-detail.tsx`), a room's changes of
// speaker (`speakers.tsx`), and a finished conversation to open lines in (`following.tsx`), the
// launch view over the sidebar's list,
// whose marks end on their own fades (`marks.tsx`), and the reply card whose `@` offers agents
// (`mentions.tsx`).
// `scripts/check-layout.mjs` drives it in WebKit through `__layout`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { AgentSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";
import { startMotionsOnTheirFrame } from "@lervo/ui";

import "../../src/app/global.css";
import "@lervo/ui/motion.css";
import { useAgentStore } from "../../src/features/agents";
import { backgroundLineOf } from "../../src/features/conversation/model/background-line";
import type { LineAgent } from "../../src/features/conversation/model/working-line";
import { StatusLine } from "../../src/features/conversation/view/StatusLine";
import { ToolLine } from "../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { UnsureMessage } from "../../src/features/conversation/view/UnsureMessage";
import { NoticeLine } from "../../src/features/connection/view/NoticeLine";
import { MAX_WINDOW_ITEMS, PAGE_ITEMS } from "../../src/features/conversation/model/window";
import { WholeMessages } from "../../src/features/conversation/view/whole-messages";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
import { arrivals } from "./arrivals";
import { earlier } from "./earlier";
import { following, followingAppend, followingGrow, followingStream } from "./following";
import {
  marks,
  marksActive,
  marksArrive,
  marksLaunch,
  marksPin,
  marksUnfold,
  marksWorking,
} from "./marks";
import { mentions } from "./mentions";
import { noticeDetail } from "./notice-detail";
import { speakers } from "./speakers";

/** What each agent does, in the order their turns started; the first leads. */
const DOING: readonly (readonly [name: string, activity: string])[] = [
  ["Ada", "Thinking"],
  ["Ben", "Read is running"],
  ["Cleo", "Retrying (2/10)"],
  ["Dev", "Writing a reply"],
  ["Eli", "Thinking"],
  ["Fay", "Thinking"],
  ["Gus", "Writing a reply"],
  ["Hal", "Waiting"],
];

interface Scene {
  readonly agents: number;
  readonly background?: number;
  /** How many of the first agents wait on the owner instead of working. */
  readonly waiting?: number;
  /** The words of each task in the background. */
  readonly command?: string;
  /** The second agent does something else. */
  readonly changed?: boolean;
  /** What the lead does instead, such as "Working". */
  readonly lead?: string;
}

function lineOf(scene: Scene): LineAgent[] {
  return DOING.slice(0, scene.agents).map(([name, activity], index) => {
    const changes = scene.changed === true && index === 1;
    const waits = index < (scene.waiting ?? 0);
    const ownActivity = index === 0 && scene.lead !== undefined ? scene.lead : activity;
    return {
      agentId: `agt_${name}`,
      name,
      lead: index === 0,
      needsYou: waits,
      retrying: !waits && activity.startsWith("Retrying"),
      activity: waits ? "Needs you" : changes ? "Bash is running" : ownActivity,
      startedAtMs: null,
    };
  });
}

function backgroundOf(count: number, command: string) {
  return backgroundLineOf(
    ["Ivy", "Jo", "Kit"].slice(0, count).map((name) => ({
      agentId: `agt_${name}`,
      name,
      working: false,
      background: {
        tasks: [{ id: `task_${name}`, kind: "command", description: command, startedAtMs: 1 }],
      },
    })),
  );
}

await withMessages("conversation", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });
startMotionsOnTheirFrame(document);
const root = createRoot(document.getElementById("root")!);
// Every agent the scenes name is on the team, so the line shows their marks as the app does.
useAgentStore.setState({
  projectId: "prj_layout",
  agents: [...DOING.map(([name]) => name), "Ivy", "Jo", "Kit"].map(
    (name) =>
      ({
        agentId: `agt_${name}`,
        displayName: name,
        status: "active",
        origin: "team",
        revision: 1,
        mark: null,
      }) as unknown as AgentSummary,
  ),
});

/** Shows a scene at once, as a new report from the session host would. */
function show(scene: Scene): void {
  const agents = lineOf(scene);
  const background = backgroundOf(scene.background ?? 0, scene.command ?? "A command");
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <div style={{ paddingBlockStart: "75vh" }} data-working-line="">
          <StatusLine agents={agents} background={background} pause={null} />
        </div>
      </RawIntlProvider>,
    );
  });
}

/** The conversation the unsure message belongs to; one object, so its opened lines persist. */
const CONVERSATION = {};

/**
 * Shows a message nobody can tell the agent got, as wide as a narrow conversation, opened or not
 * as the conversation last left it (Lervo ADE sessions, "Messages").
 */
function unsure(text: string, opened: boolean): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <div style={{ width: "320px", paddingBlockStart: "40vh" }}>
          <WholeMessages read={undefined}>
            <ToolLinesProvider
              key={String(opened)}
              conversation={CONVERSATION}
              opened={opened ? ["n1"] : []}
            >
              <UnsureMessage line="n1" text={text} message={undefined} />
            </ToolLinesProvider>
          </WholeMessages>
        </div>
      </RawIntlProvider>,
    );
  });
}

/** The conversation the tool lines belong to; one object, as for the unsure message. */
const TOOLS = {};

type ToolDetail = NonNullable<Parameters<typeof ToolLine>[0]["item"]["tool"]["detail"]>;

const LONG_QUERY =
  "password limit login attempts lockout window and the error copy the sign-in page shows";

/** Tool lines whose words fit their row, and ones whose words run past it. */
const TOOL_LINES: readonly (readonly [line: string, name: string, detail: ToolDetail])[] = [
  ["read", "Read", { subject: { kind: "path", text: "src/app.ts" } }],
  [
    "help",
    "Bash",
    {
      subject: { kind: "command", text: "lervo work --help" },
      lervo: { command: "work", flag: "help" },
    },
  ],
  [
    "help-command",
    "Bash",
    {
      subject: { kind: "command", text: "lervo work assign --help" },
      lervo: { command: "work assign", flag: "help" },
    },
  ],
  [
    "search-long",
    "Bash",
    {
      subject: { kind: "command", text: `lervo knowledge query "${LONG_QUERY}"` },
      lervo: { command: "knowledge query", subject: LONG_QUERY },
    },
  ],
  ["grep-long", "Grep", { subject: { kind: "pattern", text: LONG_QUERY.replaceAll(" ", "|") } }],
];

/**
 * Shows finished tool lines in a conversation `width` px wide, each in a `data-line` box named
 * as in `TOOL_LINES` (ADE design patterns, "One tool-line shape").
 */
function tools(width: number): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <ToolLinesProvider conversation={TOOLS} opened={[]}>
          <div style={{ width: `${String(width)}px`, paddingBlockStart: "40vh" }}>
            {TOOL_LINES.map(([line, name, detail]) => (
              <div key={line} data-line={line}>
                <ToolLine
                  item={{
                    kind: "tool_activity",
                    itemId: `itm_${line}`,
                    createdAtMs: 1,
                    state: "complete",
                    tool: { name, status: "succeeded", calls: 1, detail },
                  }}
                />
              </div>
            ))}
          </div>
        </ToolLinesProvider>
      </RawIntlProvider>,
    );
  });
}

/**
 * Shows the sidebar footer's update notice, which opens its details and offers Restart, as wide as
 * the sidebar (ADE design patterns, "Sidebar footer notices").
 */
function notice(): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <div style={{ width: "260px", paddingBlockStart: "40vh" }}>
          <NoticeLine
            notice={{ kind: "updated", stops: null }}
            more={1}
            open={false}
            onToggle={() => undefined}
            onAction={() => undefined}
          />
        </div>
      </RawIntlProvider>,
    );
  });
}

/** The working agent's next delta in the earlier-pages scene, and where its window ends. */
let earlierScene: ReturnType<typeof earlier> | undefined;

(
  globalThis as {
    __layout?: {
      show: typeof show;
      unsure: typeof unsure;
      tools: typeof tools;
      notice: typeof notice;
      noticeDetail: () => Promise<void>;
      speakers: () => void;
      following: () => void;
      followingAppend: () => void;
      followingGrow: (itemId: string) => void;
      followingStream: (itemId: string) => void;
      earlier: (opened?: number) => void;
      windowItems: () => { page: number; most: number };
      earlierDelta: () => void;
      earlierArriveWithStep: () => void;
      earlierReconnect: () => void;
      earlierHoldsStart: () => boolean;
      earlierMostItems: () => number;
      earlierEnd: () => string | undefined;
      earlierLaterLanded: () => number;
      earlierHoldsLiveEnd: () => boolean;
      earlierHoldLater: () => void;
      earlierLaterAsked: () => boolean;
      earlierLandLater: () => boolean;
      earlierHoldEarlier: () => void;
      earlierEarlierAsked: () => boolean;
      earlierFailEarlier: () => boolean;
      earlierHoldLatest: () => void;
      earlierLatestAsked: () => boolean;
      earlierLandLatest: () => boolean;
      earlierFailLatest: () => boolean;
      marks: () => void;
      marksLaunch: () => void;
      marksWorking: () => void;
      marksPin: typeof marksPin;
      marksUnfold: typeof marksUnfold;
      marksArrive: typeof marksArrive;
      marksActive: typeof marksActive;
      arrivals: ReturnType<typeof arrivals>;
      mentions: () => void;
    };
  }
).__layout = {
  show,
  unsure,
  tools,
  notice,
  noticeDetail: () => noticeDetail(root, intl),
  speakers: () => speakers(root, intl),
  following: () => following(root, intl),
  followingAppend,
  followingGrow,
  followingStream,
  earlier: (opened?: number) => {
    earlierScene = earlier(root, intl, opened);
  },
  windowItems: () => ({ page: PAGE_ITEMS, most: MAX_WINDOW_ITEMS }),
  earlierDelta: () => earlierScene?.delta(),
  earlierArriveWithStep: () => earlierScene?.arriveWithStep(),
  earlierReconnect: () => earlierScene?.reconnect(),
  earlierHoldsStart: () => earlierScene?.holdsStart() ?? false,
  earlierMostItems: () => earlierScene?.mostItems() ?? 0,
  earlierEnd: () => earlierScene?.windowEnd(),
  earlierLaterLanded: () => earlierScene?.laterLanded() ?? 0,
  earlierHoldsLiveEnd: () => earlierScene?.holdsLiveEnd() ?? true,
  earlierHoldLater: () => earlierScene?.holdLater(),
  earlierLaterAsked: () => earlierScene?.laterAsked() ?? false,
  earlierLandLater: () => earlierScene?.landLater() ?? false,
  earlierHoldEarlier: () => earlierScene?.holdEarlier(),
  earlierEarlierAsked: () => earlierScene?.earlierAsked() ?? false,
  earlierFailEarlier: () => earlierScene?.failEarlier() ?? false,
  earlierHoldLatest: () => earlierScene?.holdLatest(),
  earlierLatestAsked: () => earlierScene?.latestAsked() ?? false,
  earlierLandLatest: () => earlierScene?.landLatest() ?? false,
  earlierFailLatest: () => earlierScene?.failLatest() ?? false,
  marks: () => marks(root, intl),
  marksLaunch: () => marksLaunch(root, intl),
  marksWorking: () => marksWorking(root, intl),
  marksPin,
  marksUnfold,
  marksArrive,
  marksActive,
  arrivals: arrivals(root, intl),
  mentions: () => mentions(root, intl),
};
