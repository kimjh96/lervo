// The motion harness's scenes (ADE motion, "The six motion rules"): the shared `Presence` and
// `ViewPresence`, the working line, a status ring, a sidebar row's signs with the real working
// marks, a group of marks in its ring, the reply card with its first attachment and its first
// letter, a tool line, an agent's profile, an unsure message, a conversation's row, a wait that
// replaces a control, and the working line's opened list of agents, each as the states its one
// place shows. `main.tsx` mounts them.

import type { AgentSummary } from "@lervo/session-host-contract";
import { type ReactNode, useLayoutEffect, useRef } from "react";

import {
  InputCard,
  InputField,
  PinIcon,
  Presence,
  StatusRing,
  ViewPresence,
  Waiting,
} from "@lervo/ui";
import { FrameBox } from "../../src/app/FrameBox";
import { useLaunchViewLeaves } from "../../src/app/launch";
import "../../src/app/launch.css";
import { AgentProfile } from "../../src/features/agents/view/AgentProfile";
import { MarkStack } from "../../src/features/agents/view/MarkStack";
import { WorkingMarks } from "../../src/features/agents/view/WorkingMarks";
import type { LineAgent } from "../../src/features/conversation/model/working-line";
import { AgentList as ListOfAgents } from "../../src/features/conversation/view/AgentList";
import { ArrivingRow } from "../../src/features/conversation/view/ArrivingRow";
import { ToolLine } from "../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { ReplyButton } from "../../src/features/conversation/view/ReplyButton";
import { UnsureMessage } from "../../src/features/conversation/view/UnsureMessage";
import { WholeMessages } from "../../src/features/conversation/view/whole-messages";
import { StatusLine } from "../../src/features/conversation/view/StatusLine";
import { useWorkspaceStore, type Workspace } from "../../src/features/workspaces";
import list from "../../src/features/workspaces/view/WorkspaceList.module.css";
import { HELD_SCENES } from "./held-scenes";
import { RING_SCENES } from "./ring-scenes";

/** The words the harness shows outside a component; a harness has no message catalog. */
const PINNED = "Pinned";
const ASK = "What should Lervo do?";
const REMOVE = "Remove this conversation";
const REMOVING = "Removing";
const WORKING = "Working";
const PROJECTS = "Projects";
const EARLIER = "Earlier message";
const LAUNCH_MARK = "Lervo";

/** A scene: what its place shows in each state, how wide the place is, and what a state sets. */
export interface Scene {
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

const AGENTS: readonly (readonly [name: string, activity: string])[] = [
  ["Ada", "Thinking"],
  ["Ben", "Read is running"],
  ["Cleo", "Writing a reply"],
];

/** The agents of the working line, the first `count` of them, as the line and its list get them. */
function lineAgents(count: number): LineAgent[] {
  return AGENTS.slice(0, count).map(([name, activity], index) => ({
    agentId: `agt_${name}`,
    name,
    lead: index === 0,
    needsYou: false,
    retrying: false,
    activity,
    startedAtMs: null,
  }));
}

/** The status line with the first `count` agents at work. */
const line = (count: number) => (
  <StatusLine agents={lineAgents(count)} background={null} pause={null} />
);

/** The status line with the lead alone at work, doing `activity`. */
const alone = (activity: string) => () => (
  <StatusLine agents={[{ ...lineAgents(1)[0]!, activity }]} background={null} pause={null} />
);

/**
 * The status line's clauses: Ben waiting on the owner, Cleo retrying, and Ada at work, each one
 * named in `on`, so a scene can take any clause away.
 */
function clauses(on: readonly ("needs" | "retry" | "work")[]) {
  const [ada, ben, cleo] = lineAgents(3) as [LineAgent, LineAgent, LineAgent];
  const agents: LineAgent[] = [];
  if (on.includes("work")) agents.push(ada);
  if (on.includes("needs")) agents.push({ ...ben, needsYou: true, activity: "Needs you" });
  if (on.includes("retry")) agents.push({ ...cleo, retrying: true, activity: "Retrying (2/10)" });
  return () => <StatusLine agents={agents} background={null} pause={null} />;
}

const ROW: Workspace = {
  workspaceId: "wsp_row",
  sessions: [{ agentId: "agt_Ada", sessionId: "ses_row" }],
} as unknown as Workspace;

export const SUMMARY = {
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
function signs(): ReactNode {
  return (
    <span className={list.signs} data-probe="signs">
      <WorkingMarks workspace={ROW} />
      <Presence as="span" className={list.sign}>
        <span role="img" aria-label={PINNED} data-probe="pin">
          <PinIcon size="sm" />
        </span>
      </Presence>
    </span>
  );
}

/** Three agents a group of marks can show, each with no picture. */
const GROUP = ["Ada", "Ben", "Cleo"].map((name) => ({
  agentId: `agt_${name}`,
  displayName: name,
  mark: null,
}));

/** A group of the first `count` agents' marks in the working ring, as a sidebar row draws it. */
const group = (count: number) => () => (
  <span data-probe="group" style={{ display: "inline-flex" }}>
    <StatusRing tone="working" label={WORKING}>
      <MarkStack agents={GROUP.slice(0, count)} />
    </StatusRing>
  </span>
);

/**
 * Ada's, Ben's, and Cleo's places in the working ring, as a sidebar row draws them for a crowd of
 * `count` agents: Cleo's place shows the count over her mark once there are more than three.
 */
const crowd = (count: number) => () => (
  <span data-probe="group" style={{ display: "inline-flex" }}>
    <StatusRing tone="working" label={WORKING}>
      <MarkStack agents={GROUP} count={count} />
    </StatusRing>
  </span>
);

/**
 * Ada's and Ben's marks in the working ring, as `WorkingMarks` orders them: the `working` agents
 * first, then the one whose work goes on in the background, each in its place.
 */
const placedGroup = (working: readonly string[]) => () => {
  const agents = GROUP.slice(0, 2).toSorted(
    (a, b) => Number(!working.includes(a.agentId)) - Number(!working.includes(b.agentId)),
  );
  return (
    <span data-probe="group" style={{ display: "inline-flex" }}>
      <StatusRing tone="working" label={WORKING}>
        <MarkStack
          agents={agents}
          placeOf={(agent) => (working.includes(agent.agentId) ? "working" : "left")}
        />
      </StatusRing>
    </span>
  );
};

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

export const SCENES: Record<string, Scene> = {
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
      alone("Read is running"),
      alone("Bash is running"),
      alone("Grep is running"),
      alone("Writing a reply"),
    ],
  },
  "clauses-last-leaves": {
    width: 960,
    states: [clauses(["needs", "retry", "work"]), clauses(["needs", "retry"])],
  },
  "clauses-first-leaves": {
    width: 960,
    states: [clauses(["needs", "retry", "work"]), clauses(["retry", "work"])],
  },
  "clauses-middle-leaves": {
    width: 960,
    states: [clauses(["needs", "retry", "work"]), clauses(["needs", "work"])],
  },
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
  ...RING_SCENES,
  ...HELD_SCENES,
  "sidebar-marks": {
    width: 240,
    states: [signs, signs],
    set: (state) =>
      useWorkspaceStore.setState({ statuses: state === 1 ? { ses_row: "working" } : {} }),
  },
  // Two marks, then a third: the second mark's cut opens as the third arrives.
  "mark-group": {
    width: 240,
    states: [group(2), group(3)],
  },
  // Three agents, then four and five, as a sidebar row counts them past its three places.
  "mark-count": {
    width: 240,
    states: [crowd(0), crowd(2), crowd(3)],
  },
  // Ada and Ben at work, then Ada gone on in the background, as a sidebar row orders them.
  "mark-order": {
    width: 240,
    states: [placedGroup(["agt_Ada", "agt_Ben"]), placedGroup(["agt_Ben"])],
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
  "working-line-first-paint": { width: 160, states: [() => null, () => line(3)] },
  "agent-list": {
    width: 360,
    states: [1, 2].map((count) => () => <ListOfAgents agents={lineAgents(count)} />),
  },
  // A conversation row that the virtual list mounts without its arriving, as on a scroll.
  "conversation-row": {
    width: 480,
    states: [
      () => null,
      () => (
        <ArrivingRow arrived={false} measure={() => undefined}>
          <p>{EARLIER}</p>
        </ArrivingRow>
      ),
    ],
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
  // The launch view leaves as the window's frame arrives in its place.
  launch: {
    width: 320,
    states: [false, true].map((launched) => () => <Launch launched={launched} />),
  },
};

/**
 * The launch view as `index.html` draws it, outside React, which leaves as the frame that replaces
 * it arrives (ADE motion, "Launch"). The harness writes the mark's name where the app draws the mark.
 */
function Launch(props: { launched: boolean }) {
  const place = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = document.createElement("div");
    view.id = "launch";
    view.className = "launch";
    view.textContent = LAUNCH_MARK;
    place.current?.append(view);
    return () => view.remove();
  }, []);
  useLaunchViewLeaves(props.launched);
  return (
    <div ref={place}>
      {props.launched ? (
        <FrameBox folded={false}>
          <span>{PROJECTS}</span>
        </FrameBox>
      ) : null}
    </div>
  );
}

function profile(): ReactNode {
  return (
    <div data-probe="profile">
      <AgentProfile agentId="agt_Ada" />
    </div>
  );
}
