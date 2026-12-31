// The layout harness's page (Lervo ADE rooms, "The working line"). It mounts the real working line
// as wide as the window, so a driver can widen the window, press the line, and change what its
// agents do, and it shows an unsure message to open and fold, tool lines at a given width, the
// sidebar footer's notice line and its lazy detail (`notice-detail.tsx`), the footer before and after its chunk is there (`footer.tsx`), a room's changes of
// speaker (`speakers.tsx`), the launch view over the sidebar's list,
// whose marks end on their own fades (`marks.tsx`), a question's choices (`options.tsx`), a
// sub-conversation's header (`title.tsx`), mentions to hold (`mention-tints.tsx`), the reply card whose `@` offers agents
// (`mentions.tsx`), the conversation header over a core that refuses to remove (`removal.tsx`), and the folders a
// removal left (`left-folders.tsx`), and what adding a project did with its hooks
// (`added-hooks.tsx`), and everything that opens in place (`disclosures.tsx`).
// `scripts/check-layout.mjs` drives it in WebKit through `__layout`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import type { AgentSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";
import { Disclosure, startMotionsOnTheirFrame } from "@lervo/ui";

import "../../../src/app/global.css";
import "@lervo/ui/motion.css";
import { useAgentStore } from "../../../src/features/agents";
import { fitsIn } from "../../../src/features/conversation/model/line-fit";
import type { LineAgent } from "../../../src/features/conversation/model/working-line";
import { StatusLine } from "../../../src/features/conversation/view/StatusLine";
import { ToolLine } from "../../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../../src/features/conversation/view/ToolLinesProvider";
import { UnsureMessage } from "../../../src/features/conversation/view/UnsureMessage";
import { NoticeLine } from "../../../src/features/connection/view/NoticeLine";
import {
  type ReadMessage,
  WholeMessages,
} from "../../../src/features/conversation/view/whole-messages";
import { useWorkspaceStore } from "../../../src/features/workspaces";
import { defaultLocale, messagesFor, withMessages } from "../../../src/i18n/catalog";
import { arrivals } from "./arrivals";
import {
  marks,
  marksActive,
  marksArrive,
  LAUNCH_VIEW,
  marksLaunch,
  marksPin,
  marksUnfold,
  marksWorking,
} from "./marks";
import { addedHooks, type ShownHooks } from "./added-hooks";
import { disclosures } from "./disclosures";
import { toolOutput } from "./tool-output";
import { footer, footerNotice, loadFooter } from "./footer";
import { leftFolders, unclosed } from "./left-folders";
import { mentionTints } from "./mention-tints";
import { mentions } from "./mentions";
import { noticeDetail } from "./notice-detail";
import { type Chosen, options } from "./options";
import { refuse, removal } from "./removal";
import { speakers } from "./speakers";
import { title, titles } from "./title";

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
  /** How many more agents are out of their turn while their command runs. */
  readonly background?: number;
  /** How many of the first agents wait on the owner instead of working. */
  readonly waiting?: number;
  /** The words of each such command. */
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
      state: waits ? "needsYou" : "working",
      retrying: !waits && activity.startsWith("Retrying"),
      activity: waits ? "Needs you" : changes ? "Bash is running" : ownActivity,
      startedAtMs: null,
      tasks: [],
      unconfirmed: false,
      waits: [],
    };
  });
}

/** The first `count` agents whose turn ended while `command` still runs. */
const leftOf = (count: number, command: string): LineAgent[] =>
  ["Ivy", "Jo", "Kit"].slice(0, count).map((name) => ({
    agentId: `agt_${name}`,
    name,
    lead: false,
    state: "working",
    retrying: false,
    activity: "Working",
    startedAtMs: null,
    tasks: [{ id: `task_${name}`, kind: "command", description: command, startedAtMs: 1 }],
    unconfirmed: false,
    waits: [],
  }));

await withMessages("conversation", () => Promise.resolve());
await withMessages("workspace-header", () => Promise.resolve());
await withMessages("removal-notes", () => Promise.resolve());
await withMessages("added-hooks", () => Promise.resolve());
await withMessages("footer-notices", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });
startMotionsOnTheirFrame(document);
/** The left folders a person opened since they were last shown. */
const openedFolders: string[] = [];
/** The commands a person copied since the added hooks were last shown. */
const copiedCommands: string[] = [];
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
  const agents = [...lineOf(scene), ...leftOf(scene.background ?? 0, scene.command ?? "A command")];
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <div style={{ paddingBlockStart: "75vh" }} data-working-line="">
          <StatusLine agents={agents} pause={null} />
        </div>
      </RawIntlProvider>,
    );
  });
}

/** The conversation the unsure message belongs to; one object, so its opened lines persist. */
const CONVERSATION = {};

/**
 * Shows a message nobody can tell the agent got, as wide as a narrow conversation, opened or not
 * as the conversation last left it (Lervo ADE sessions, "Messages"). `whole` reads all of it, under
 * a number each scene takes for itself.
 */
function unsure(
  text: string,
  opened: boolean,
  whole?: { message: string; read: ReadMessage },
): void {
  const line = whole?.message ?? "n1";
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <div style={{ width: "320px", paddingBlockStart: "40vh" }}>
          <WholeMessages value={whole?.read}>
            <ToolLinesProvider
              key={`${line} ${String(opened)}`}
              conversation={CONVERSATION}
              opened={opened ? [line] : []}
            >
              <UnsureMessage line={line} text={text} message={whole?.message} />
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
          <Disclosure
            open={false}
            line={
              <NoticeLine
                notice={{ kind: "updated", stops: null }}
                more={1}
                open={false}
                onToggle={() => undefined}
                onAction={() => undefined}
              />
            }
          >
            {null}
          </Disclosure>
        </div>
      </RawIntlProvider>,
    );
  });
}

(
  globalThis as {
    __layout?: {
      show: typeof show;
      /** The line's own rule for words a room cuts, so no check has another. */
      fitsIn: typeof fitsIn;
      unsure: typeof unsure;
      tools: typeof tools;
      notice: typeof notice;
      noticeDetail: () => Promise<void>;
      disclosures: () => Promise<void>;
      toolOutput: (line: string, lines: number) => void;
      footer: (waiting: boolean) => void;
      footerNotice: typeof footerNotice;
      loadFooter: () => void;
      speakers: () => ReturnType<typeof speakers>;
      marks: () => void;
      launchView: string;
      marksLaunch: () => void;
      marksWorking: () => void;
      marksPin: typeof marksPin;
      marksUnfold: typeof marksUnfold;
      marksArrive: typeof marksArrive;
      marksActive: typeof marksActive;
      arrivals: ReturnType<typeof arrivals>;
      options: (chosen?: Chosen) => void;
      title: (shown?: Parameters<typeof titles>[0]) => void;
      titles: typeof titles;
      mentionTints: () => void;
      mentions: () => void;
      removal: (code: string, held?: boolean) => void;
      refuse: () => void;
      leftFolders: (
        paths: readonly string[],
        unread?: Parameters<typeof leftFolders>[3],
      ) => Promise<void>;
      unclosed: (titles: readonly (string | null)[], code: string) => Promise<void>;
      openedFolders: string[];
      addedHooks: (shown: ShownHooks) => void;
      copiedCommands: string[];
      newWorkRequests: () => number;
    };
  }
).__layout = {
  show,
  fitsIn,
  unsure,
  tools,
  notice,
  noticeDetail: () => noticeDetail(root, intl),
  disclosures: () => disclosures(root, intl),
  toolOutput: (line, lines) => toolOutput(root, intl, line, lines),
  footer: (waiting) => footer(root, intl, waiting),
  footerNotice,
  loadFooter,
  speakers: () => speakers(root, intl),
  marks: () => marks(root, intl),
  launchView: LAUNCH_VIEW,
  marksLaunch: () => marksLaunch(root, intl),
  marksWorking: () => marksWorking(root, intl),
  marksPin,
  marksUnfold,
  marksArrive,
  marksActive,
  arrivals: arrivals(root, intl),
  options: (chosen?: Chosen) => options(root, chosen),
  title: (shown) => title(root, intl, shown),
  titles,
  mentionTints: () => mentionTints(root),
  mentions: () => mentions(root, intl),
  removal: (code, held) => removal(root, intl, code, held),
  refuse,
  leftFolders: (paths, unread = []) => {
    openedFolders.length = 0;
    return leftFolders(root, intl, paths, unread, (path) => openedFolders.push(path));
  },
  unclosed: (titles, code) => unclosed(root, intl, titles, code),
  openedFolders,
  addedHooks: (shown) => {
    openedFolders.length = 0;
    copiedCommands.length = 0;
    addedHooks(root, intl, shown, {
      opened: (path) => openedFolders.push(path),
      copied: (text) => copiedCommands.push(text),
    });
  },
  copiedCommands,
  newWorkRequests: () => useWorkspaceStore.getState().newWorkRequests,
};
