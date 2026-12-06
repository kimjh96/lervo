// The motion harness's page (ADE motion, "The six motion rules"). It mounts real components in
// one place each, the shared `Presence` and `ViewPresence`, the working line, a sidebar row's signs
// with the real working marks, the reply card with its first attachment and its first letter, a
// tool line, an agent's profile, an unsure message, a wait that replaces a control, and the working
// line's opened list of agents, and changes what they show on a virtual clock, so a driver can read
// every frame of the change. `scripts/check-motion-rules.mjs` drives it in WebKit through
// `__motion`.
//
// It lives outside `src`, as the catalog does, and reaches the features' internals on purpose: the
// app's own bundle never includes it.
import type { AgentSummary } from "@lervo/session-host-contract";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createIntl, RawIntlProvider } from "react-intl";

import "../../src/ui/base.css";
import "../../src/app/global.css";
import "../../src/ui/motion.css";
import { useAgentStore } from "../../src/features/agents";
import { AgentProfile } from "../../src/features/agents/view/AgentProfile";
import { WorkingMarks } from "../../src/features/agents/view/WorkingMarks";
import { type LineAgent, lineShapeOf } from "../../src/features/conversation/model/working-line";
import { AgentList as ListOfAgents } from "../../src/features/conversation/view/AgentList";
import { ToolLine } from "../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { ReplyButton } from "../../src/features/conversation/view/ReplyButton";
import { UnsureMessage } from "../../src/features/conversation/view/UnsureMessage";
import { WholeMessages } from "../../src/features/conversation/view/whole-messages";
import { WorkingAgents } from "../../src/features/conversation/view/WorkingAgents";
import { useWorkspaceStore, type Workspace } from "../../src/features/workspaces";
import list from "../../src/features/workspaces/view/WorkspaceList.module.css";
import { defaultLocale, messagesFor, withMessages } from "../../src/i18n/catalog";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";
import { PinIcon } from "../../src/ui/icons";
import { InputCard, InputField } from "../../src/ui/InputCard";
import { Presence } from "../../src/ui/Presence";
import { ViewPresence } from "../../src/ui/ViewPresence";
import { Waiting } from "../../src/ui/Waiting";
import { tick } from "./clock";
import { read, type Reading, watch } from "./frames";

/** The words the harness shows outside a component; a harness has no message catalog. */
const PINNED = "Pinned";
const ASK = "What should Lervo do?";
const REMOVE = "Remove this conversation";
const REMOVING = "Removing";

/** A scene: what its place shows in each state, how wide the place is, and what a state sets. */
interface Scene {
  readonly width?: number;
  readonly states: readonly (() => ReactNode)[];
  /** Sets the stores a state reads, before it renders. */
  readonly set?: (state: number) => void;
}

/** Content that changes in one place through `Presence`, keyed by what it says. */
const said = (...texts: readonly (string | null)[]) =>
  texts.map((text) => () => (
    <Presence contentKey={text ?? "none"}>{text === null ? null : <span>{text}</span>}</Presence>
  ));

/** The same, for a change the person makes, which waits for no dwell. */
const answered = (...texts: readonly string[]) =>
  texts.map((text) => () => (
    <Presence contentKey={text} dwell={false}>
      <span>{text}</span>
    </Presence>
  ));

const AGENTS: readonly (readonly [name: string, activity: string, group: string])[] = [
  ["Ada", "Thinking", "Thinking"],
  ["Ben", "Read is running", "Read"],
  ["Cleo", "Writing a reply", "Writing"],
];

/** The agents of the working line, the first `count` of them, as the line and its list get them. */
function lineAgents(count: number): LineAgent[] {
  return AGENTS.slice(0, count).map(([name, activity, group], index) => ({
    agentId: `agt_${name}`,
    name,
    lead: index === 0,
    needsYou: false,
    retrying: false,
    activity,
    group,
    startedAtMs: null,
  }));
}

/**
 * The working line with the first agents, or the agents named, the second doing `second` when it
 * is given.
 */
function line(
  count: number | readonly string[],
  second?: readonly [activity: string, group: string],
) {
  const shown =
    typeof count === "number"
      ? AGENTS.slice(0, count)
      : AGENTS.filter(([name]) => count.includes(name));
  const agents: LineAgent[] = shown.map(([name, activity, group], index) => ({
    agentId: `agt_${name}`,
    name,
    lead: index === 0,
    needsYou: false,
    retrying: false,
    activity: index === 1 && second !== undefined ? second[0] : activity,
    group: index === 1 && second !== undefined ? second[1] : group,
    startedAtMs: null,
  }));
  const shape = lineShapeOf(agents, false);
  return shape === null ? null : <WorkingAgents shape={shape} agents={agents} background={null} />;
}

const ROW: Workspace = {
  workspaceId: "wsp_row",
  sessions: [{ agentId: "agt_Ada", sessionId: "ses_row" }],
} as unknown as Workspace;

/** A folded team room's row: its own agents and those working under it, past three marks. */
const CROWD = ["Ada", "Ben", "Cleo", "Dan", "Eve", "Fay"] as const;
const CROWDED: Workspace = {
  workspaceId: "wsp_crowded",
  sessions: CROWD.map((name) => ({ agentId: `agt_${name}`, sessionId: `ses_${name}` })),
} as unknown as Workspace;

const SUMMARY = {
  agentId: "agt_Ada",
  displayName: "Ada",
  roleId: "core-engineer",
  roleName: "Core Engineer",
  status: "active",
  origin: "team",
  revision: 1,
  mark: null,
} as unknown as AgentSummary;

/** A sidebar row's signs, as `WorkspaceList` draws them: the working marks, then the pin. */
function signs(workspace: Workspace = ROW): ReactNode {
  return (
    <span className={list.signs} data-probe="signs">
      <WorkingMarks workspace={workspace} />
      <Presence as="span" className={list.sign}>
        <span role="img" aria-label={PINNED} data-probe="pin">
          <PinIcon size="sm" />
        </span>
      </Presence>
    </span>
  );
}

const TOOLS = {};
const UNSURE = {};

const tool = (status: "running" | "succeeded", calls: number) => () => (
  <ToolLinesProvider conversation={TOOLS} opened={[]}>
    <ToolLine
      item={{
        kind: "tool_activity",
        itemId: "itm_tool",
        createdAtMs: 1,
        state: status === "running" ? "streaming" : "complete",
        tool: { name: "Read", status, calls },
      }}
    />
  </ToolLinesProvider>
);

const SCENES: Record<string, Scene> = {
  swap: { states: said("Saving the file", "Saved") },
  interrupt: { states: said(null, "Restarted") },
  rapid: {
    states: said("Reading files", "Running tests", "Checking types", "Waiting for review"),
  },
  dwell: { states: said(null, "Restarted", "Connecting") },
  "swap-back": { states: answered("Stop", "Send", "Stop") },
  activity: {
    width: 960,
    states: [
      () => line(2),
      () => line(2, ["Bash is running", "Bash"]),
      () => line(2, ["Grep is running", "Grep"]),
      () => line(2, ["Writing a reply", "Writing"]),
    ],
  },
  "names-last-leaves": { width: 960, states: [() => line(3), () => line(2)] },
  "names-first-leaves": { width: 960, states: [() => line(3), () => line(["Ben", "Cleo"])] },
  "names-middle-leaves": { width: 960, states: [() => line(3), () => line(["Ada", "Cleo"])] },
  views: {
    width: 600,
    states: ["Fix the flaky test", "Ship the release", "Read the logs"].map((words) => () => (
      <div style={{ display: "flex", height: "200px" }}>
        <ViewPresence view={words}>
          <p style={{ margin: "var(--space-24)" }}>{words}</p>
        </ViewPresence>
      </div>
    )),
  },
  "sidebar-marks": {
    width: 240,
    states: [signs, signs],
    set: (state) =>
      useWorkspaceStore.setState({ statuses: state === 1 ? { ses_row: "working" } : {} }),
  },
  // Three agents work, then five (three marks and "+2"), then six ("+3").
  "sidebar-count": {
    width: 240,
    states: [0, 1, 2].map(() => () => signs(CROWDED)),
    set: (state) =>
      useWorkspaceStore.setState({
        statuses: Object.fromEntries(
          CROWD.slice(0, [3, 5, 6][state]).map((name) => [`ses_${name}`, "working"]),
        ),
      }),
  },
  "first-attachment": {
    width: 480,
    states: [false, true].map((attached) => () => (
      <div data-probe="card">
        <InputCard
          surface="input"
          layout="line"
          onSubmit={() => {}}
          attachments={attached ? <span style={{ display: "block", height: 40 }} /> : null}
        >
          <span>{ASK}</span>
        </InputCard>
      </div>
    )),
  },
  // The reply card empty, with its first letter, and empty again: its button comes and goes.
  "reply-first-letter": {
    width: 480,
    states: ["", "W", ""].map((text) => () => (
      <InputCard surface="floating" layout="line" onSubmit={() => {}}>
        <InputField
          size="body"
          rows={1}
          label={ASK}
          placeholder={ASK}
          value={text}
          onChange={() => {}}
          onSubmit={() => {}}
        />
        <ReplyButton shown={text !== ""} stops={false} disabled={false} onStop={undefined} />
      </InputCard>
    )),
  },
  // During a turn the reply card's button stops; a letter turns it into send, and deleting the
  // letter turns it back.
  "reply-stop-swap": {
    width: 480,
    states: ["", "W", ""].map((text) => () => (
      <InputCard surface="floating" layout="line" onSubmit={() => {}}>
        <InputField
          size="body"
          rows={1}
          label={ASK}
          placeholder={ASK}
          value={text}
          onChange={() => {}}
          onSubmit={() => {}}
        />
        <ReplyButton shown stops={text === ""} disabled={false} onStop={() => {}} />
      </InputCard>
    )),
  },
  "tool-finishes": { width: 480, states: [tool("running", 1), tool("succeeded", 3)] },
  "profile-late-section": {
    width: 480,
    states: [() => null, profile, profile],
    set: (state) =>
      useWorkspaceStore.setState({ advertisedCommands: state === 2 ? ["agent.status"] : null }),
  },
  "unsure-first-paint": {
    width: 320,
    states: [
      () => null,
      () => (
        <WholeMessages read={undefined}>
          <ToolLinesProvider conversation={UNSURE} opened={[]}>
            <UnsureMessage
              line="n1"
              text={"Run the release check again. ".repeat(12)}
              message={undefined}
            />
          </ToolLinesProvider>
        </WholeMessages>
      ),
    ],
  },
  "working-line-first-paint": { width: 360, states: [() => null, () => line(3)] },
  "agent-list": {
    width: 360,
    states: [1, 2].map((count) => () => <ListOfAgents agents={lineAgents(count)} />),
  },
  "wait-replaces": {
    width: 480,
    states: [false, true].map((waiting) => () => (
      <span data-probe="slot" style={{ display: "inline-flex" }}>
        <Presence as="span" justify="end" contentKey={waiting ? "waiting" : "idle"}>
          {waiting ? <Waiting label={REMOVING} justify="end" /> : <span>{REMOVE}</span>}
        </Presence>
      </span>
    )),
  },
};

function profile(): ReactNode {
  return (
    <div data-probe="profile">
      <AgentProfile agentId="agt_Ada" />
    </div>
  );
}

/** Adapters that do nothing: the harness sends nothing anywhere. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => quiet });

await withMessages("conversation", () => Promise.resolve());
await withMessages("agent-profile", () => Promise.resolve());
const intl = createIntl({ locale: defaultLocale, messages: messagesFor(defaultLocale) });
const root = createRoot(document.getElementById("root")!);
useAgentStore.setState({
  projectId: "prj_motion",
  agents: CROWD.map((name) => ({ ...SUMMARY, agentId: `agt_${name}`, displayName: name })),
});

let place: HTMLElement | null = null;
let changes: () => number = () => 0;
const own = (element: HTMLDivElement | null) => {
  if (element === null || element === place) return;
  place = element;
  changes = watch(element);
};

/** Shows a scene's state at once, as a new report from the session host would. */
function show(name: string, state: number): void {
  const scene = SCENES[name];
  if (scene === undefined) throw new Error(`no scene ${name}`);
  scene.set?.(state);
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={ADAPTERS}>
          <div style={{ paddingBlockStart: "40vh", paddingInline: "var(--space-24)" }}>
            <div ref={own} data-place="" style={{ width: scene.width ?? 320 }}>
              {scene.states[state]?.()}
            </div>
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}

(globalThis as { __motion?: unknown }).__motion = {
  scenes: Object.keys(SCENES),
  show,
  /** Moves the animations to `now`, then reads the frame and the elements that joined or left. */
  frame,
  /**
   * Shows a state and reads its first frame in one task, so no rendering update can run between
   * them: a resize observation that lands in such an update would change the first frame, and the
   * verdict on the first paint would then depend on the runner's load (pli_d701569d).
   */
  showFirst(name: string, state: number, now: number, reading: Reading) {
    show(name, state);
    return frame(now, reading);
  },
};

function frame(now: number, reading: Reading) {
  tick(now);
  if (place === null) throw new Error("nothing is shown");
  return { ...read(place, reading), changes: changes() };
}
