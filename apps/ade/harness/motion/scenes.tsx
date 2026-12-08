// The motion harness's scenes (ADE motion, "The six motion rules"): the shared `Presence` and
// `ViewPresence`, the working line, a status ring, a sidebar row's signs with the real working
// marks, the reply card with its first attachment and its first letter, a tool line, an agent's
// profile, an unsure message, a wait that replaces a control, and the working line's opened list of
// agents, each as the states its one place shows. `main.tsx` mounts them.

import type { AgentSummary } from "@lervo/session-host-contract";
import { type ReactNode, useLayoutEffect, useRef } from "react";

import { InputCard, InputField, PinIcon, Presence, ViewPresence, Waiting } from "@lervo/ui";
import { FrameBox } from "../../src/app/FrameBox";
import { useLaunchViewLeaves } from "../../src/app/launch";
import "../../src/app/launch.css";
import { AgentProfile } from "../../src/features/agents/view/AgentProfile";
import { WorkingMarks } from "../../src/features/agents/view/WorkingMarks";
import type { LineAgent } from "../../src/features/conversation/model/working-line";
import { AgentList as ListOfAgents } from "../../src/features/conversation/view/AgentList";
import { ToolLine } from "../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { ReplyButton } from "../../src/features/conversation/view/ReplyButton";
import { UnsureMessage } from "../../src/features/conversation/view/UnsureMessage";
import { WholeMessages } from "../../src/features/conversation/view/whole-messages";
import { StatusLine } from "../../src/features/conversation/view/StatusLine";
import { useWorkspaceStore, type Workspace } from "../../src/features/workspaces";
import list from "../../src/features/workspaces/view/WorkspaceList.module.css";
import { RING_SCENES } from "./ring-scenes";

/** The words the harness shows outside a component; a harness has no message catalog. */
const PINNED = "Pinned";
const ASK = "What should Lervo do?";
const REMOVE = "Remove this conversation";
const REMOVING = "Removing";
const PROJECTS = "Projects";
const PROJECT = "lervo";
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
  "sidebar-marks": {
    width: 240,
    states: [signs, signs],
    set: (state) =>
      useWorkspaceStore.setState({ statuses: state === 1 ? { ses_row: "working" } : {} }),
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
  // The project list's room arrives with the list inside it, as the top-left project switcher
  // opens: the room's `Presence` holds the list's own `Presence` (pli_7361879e).
  "nested-arrival": {
    width: 320,
    states: [false, true, false].map((open) => () => (
      <Presence dwell={false}>
        {open ? (
          <div>
            <span>{PROJECTS}</span>
            <Presence>
              <ul>
                <li>{PROJECT}</li>
              </ul>
            </Presence>
          </div>
        ) : null}
      </Presence>
    )),
  },
  // Content comes to an empty place while the place's holder still arrives, as a message's image
  // that finished reading while its conversation faded in (pli_31daa156).
  "late-arrival-in-holder": {
    width: 320,
    states: [null, false, true].map((read) => () => (
      <Presence dwell={false}>
        {read === null ? null : (
          <div>
            <span>{PROJECTS}</span>
            <Presence as="span" held fill>
              {read ? <span>{PROJECT}</span> : null}
            </Presence>
          </div>
        )}
      </Presence>
    )),
  },
  // A workspace row that starts while its room leaves and comes back: the room leaves while the
  // row still rises, a later change restarts that leaving, and the room returns (Bora,
  // pli_65b9760e). State 1 starts the row again in the same room.
  "row-returns-mid-arrival": {
    width: 320,
    states: (
      [
        ["Projects", 1],
        ["Projects", 2],
        ["Saved", 0],
        ["Restarted", 0],
        ["Projects", 2],
      ] as const
    ).map(([room, row]) => () => (
      <Presence contentKey={room} dwell={false}>
        {row === 0 ? (
          <span>{room}</span>
        ) : (
          <ul className={list.rows} data-probe="room">
            <li key={row} data-arrived="true" data-probe="row">
              {PROJECT}
            </li>
          </ul>
        )}
      </Presence>
    )),
  },
  // The launch view leaves as the window's frame arrives in its place.
  launch: {
    width: 320,
    states: [false, true].map((launched) => () => <Launch launched={launched} />),
  },
  // A view arrives with a place of its own inside it, as a conversation arrives with its parts.
  "nested-view-arrival": {
    width: 600,
    states: ["Fix the flaky test", "Ship the release"].map((words) => () => (
      <div style={{ display: "flex", height: "200px" }}>
        <ViewPresence view={words}>
          <p style={{ margin: "var(--space-24)" }}>{words}</p>
          {words === "Ship the release" ? (
            <Presence>
              <span>{PROJECT}</span>
            </Presence>
          ) : null}
        </ViewPresence>
      </div>
    )),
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
