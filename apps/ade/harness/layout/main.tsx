// The layout harness's page (Lervo ADE rooms, "The working line"). It mounts the real working line
// as wide as the window, so a driver can widen the window, press the line, and change what its
// agents do, and it shows an unsure message to open and fold and tool lines at a given width.
// `scripts/check-layout.mjs` drives it in WebKit through `__layout`.
//
// It lives outside `src`, as the catalog does, and reaches the conversation's internals on
// purpose: the app's own bundle never includes it.
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import "../../src/ui/base.css";
import "../../src/app/global.css";
import "../../src/ui/motion.css";
import { backgroundLineOf } from "../../src/features/conversation/model/background-line";
import { type LineAgent, lineShapeOf } from "../../src/features/conversation/model/working-line";
import { ToolLine } from "../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { UnsureMessage } from "../../src/features/conversation/view/UnsureMessage";
import { WholeMessages } from "../../src/features/conversation/view/whole-messages";
import { WorkingAgents } from "../../src/features/conversation/view/WorkingAgents";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";

/** What each agent does, in the order their turns started; the first leads. */
const DOING: readonly (readonly [name: string, activity: string, group: string])[] = [
  ["Ada", "Thinking", "Thinking"],
  ["Ben", "Read is running", "Read"],
  ["Cleo", "Retrying (2/10)", "Retrying"],
  ["Dev", "Writing a reply", "Writing"],
  ["Eli", "Thinking", "Thinking"],
  ["Fay", "Thinking", "Thinking"],
  ["Gus", "Writing a reply", "Writing"],
  ["Hal", "Waiting", "Waiting"],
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
  /** What the lead does instead, as its words and its group, such as `["Working", "Working"]`. */
  readonly lead?: readonly [activity: string, group: string];
}

function lineOf(scene: Scene): LineAgent[] {
  return DOING.slice(0, scene.agents).map(([name, activity, group], index) => {
    const changes = scene.changed === true && index === 1;
    const waits = index < (scene.waiting ?? 0);
    const [ownActivity, ownGroup] =
      index === 0 && scene.lead !== undefined ? scene.lead : [activity, group];
    return {
      agentId: `agt_${name}`,
      name,
      lead: index === 0,
      needsYou: waits,
      retrying: !waits && group === "Retrying",
      activity: waits ? "Needs you" : changes ? "Bash is running" : ownActivity,
      group: waits ? "Needs you" : changes ? "Bash" : ownGroup,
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
const root = createRoot(document.getElementById("root")!);

/** Shows a scene at once, as a new report from the session host would. */
function show(scene: Scene): void {
  const agents = lineOf(scene);
  const background = backgroundOf(scene.background ?? 0, scene.command ?? "A command");
  const shape = lineShapeOf(agents, background !== null);
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <div style={{ paddingBlockStart: "75vh" }}>
          {shape === null ? null : (
            <WorkingAgents shape={shape} agents={agents} background={background} />
          )}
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

(
  globalThis as {
    __layout?: { show: typeof show; unsure: typeof unsure; tools: typeof tools };
  }
).__layout = { show, unsure, tools };
