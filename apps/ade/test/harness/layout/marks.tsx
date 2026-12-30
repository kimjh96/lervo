// The layout harness's marks that end on their own fades (ADE motion, "Coming and going" and
// "Moving a row"). It shows the launch view as `index.html` draws it over the real sidebar list,
// so `scripts/layout-marks.mjs` can leave the launch view, pin a row, and unfold a conversation
// while the first frame comes late, and read whether each fade ran to its end. It also brings a
// conversation and moves another to the top by its activity, so the scene can read whether a row
// the list reorders after its fade fades again. Its working rows show their agents' marks in the
// working ring, as the app's frame draws them, so the scene can read where each mark sits in it.
import { Fragment, type ReactNode, useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import "../../../src/app/launch.css";
import { LAUNCH_VIEW_ID, useLaunchViewLeaves } from "../../../src/app/App/launch";
import { useAgentStore, WorkingMarks } from "../../../src/features/agents";
import { useWorkspaceStore, type Workspace, WorkspaceList } from "../../../src/features/workspaces";
import { type Adapters, AdaptersProvider } from "../../../src/ports";

/** Every adapter the list reaches: a call does nothing, and anything it hands back does too. */
const NOTHING: unknown = new Proxy(() => undefined, { get: () => NOTHING });

const PROJECT = "prj_marks";

/** A time of activity, later with `minute`, so the list orders conversations by it. */
const activeAt = (minute: number) => new Date(Date.UTC(2026, 11, 8, 0, minute)).toISOString();

/** The latest minute of activity given so far, so each later one goes to the top. */
let latest = 10;

const conversation = (workspaceId: string, minute: number, parentWorkspaceId?: string): Workspace =>
  ({
    workspaceId,
    title: workspaceId.slice(4),
    branch: workspaceId,
    projectId: PROJECT,
    repositoryName: "lervo",
    sessions: [],
    activeAt: activeAt(minute),
    ...(parentWorkspaceId === undefined ? {} : { parentWorkspaceId }),
  }) as unknown as Workspace;

/** Three conversations, the first with two sub-conversations folded under it, latest first. */
const CONVERSATIONS = [
  conversation("wsp_parent", 5),
  conversation("wsp_sub_one", 4, "wsp_parent"),
  conversation("wsp_sub_two", 3, "wsp_parent"),
  conversation("wsp_second", 2),
  conversation("wsp_third", 1),
];

/** Finds the launch view in the page. */
export const LAUNCH_VIEW = `#${LAUNCH_VIEW_ID}`;

/** The launch view, drawn outside React as `index.html` draws it before any script runs. */
function Launch(props: { launched: boolean }) {
  useLayoutEffect(() => {
    if (document.getElementById(LAUNCH_VIEW_ID) !== null) return;
    const view = document.createElement("div");
    view.id = LAUNCH_VIEW_ID;
    view.className = "launch";
    const mark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    mark.setAttribute("class", "launch-mark");
    view.append(mark);
    document.body.append(view);
  }, []);
  useLaunchViewLeaves(props.launched);
  return null;
}

/** How many times the list was shown: each showing mounts it anew, so no scene inherits a move. */
let shown = 0;

/** The row signs the app's frame draws: the working agents' marks in their ring. */
const working = (workspace: Workspace, folded: readonly Workspace[]) => (
  <WorkingMarks workspace={workspace} folded={folded} />
);

function render(root: Root, intl: IntlShape, children: ReactNode): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={NOTHING as Adapters}>
          <Fragment key={shown}>
            <div style={{ width: "260px" }}>
              <WorkspaceList newWorkShown projectId={PROJECT} connected rowSigns={working} />
            </div>
            {children}
          </Fragment>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}

/** Shows the sidebar's list with the sub-conversations folded, under the launch view. */
export function marks(root: Root, intl: IntlShape): void {
  useWorkspaceStore.setState({
    workspaces: CONVERSATIONS,
    loaded: true,
    arrived: new Set(),
    folded: new Set(["wsp_parent"]),
  });
  document.getElementById(LAUNCH_VIEW_ID)?.remove();
  shown += 1;
  render(root, intl, <Launch launched={false} />);
}

/** Five agents, as many as a row's group shows places for and two more. */
const AGENTS = ["Ada", "Ben", "Cleo", "Dev", "Eli"];

/**
 * Shows two working rows: one with three agents at work, a place each, and one with five, whose
 * last place counts the two past it.
 */
export function marksWorking(root: Root, intl: IntlShape): void {
  const at = (workspaceId: string, minute: number, count: number): Workspace =>
    ({
      ...conversation(workspaceId, minute),
      sessions: AGENTS.slice(0, count).map((name) => ({
        agentId: `agt_${name}`,
        sessionId: `${workspaceId}_${name}`,
      })),
    }) as Workspace;
  const workspaces = [at("wsp_three", 2, 3), at("wsp_crowd", 1, AGENTS.length)];
  useAgentStore.setState({
    agents: AGENTS.map((name) => ({ agentId: `agt_${name}`, displayName: name, mark: null })),
  } as unknown as Parameters<typeof useAgentStore.setState>[0]);
  useWorkspaceStore.setState({
    workspaces,
    loaded: true,
    arrived: new Set(),
    folded: new Set(),
    statuses: Object.fromEntries(
      workspaces.flatMap((workspace) =>
        (workspace.sessions ?? []).map((session) => [session.sessionId, "working"] as const),
      ),
    ),
  });
  document.getElementById(LAUNCH_VIEW_ID)?.remove();
  shown += 1;
  render(root, intl, null);
}

/** Leaves the launch view, as the frame's first paint does. */
export function marksLaunch(root: Root, intl: IntlShape): void {
  render(root, intl, <Launch launched />);
}

/** Pins `workspaceId`, so its row leaves its place and arrives at the top. */
export function marksPin(workspaceId: string): void {
  flushSync(() => {
    useWorkspaceStore.setState((store) => ({
      workspaces: store.workspaces.map((workspace) =>
        workspace.workspaceId === workspaceId
          ? ({ ...workspace, pinnedAt: new Date(0).toISOString() } as Workspace)
          : workspace,
      ),
    }));
  });
}

/** Brings `workspaceId` as the latest conversation, so its row arrives at the top. */
export function marksArrive(workspaceId: string): void {
  latest += 1;
  flushSync(() => {
    useWorkspaceStore.setState((store) => ({
      workspaces: [...store.workspaces, conversation(workspaceId, latest)],
      arrived: new Set([...store.arrived, workspaceId]),
    }));
  });
}

/** Gives `workspaceId` the latest activity, so its row goes above the others it was below. */
export function marksActive(workspaceId: string): void {
  latest += 1;
  flushSync(() => {
    useWorkspaceStore.setState((store) => ({
      workspaces: store.workspaces.map((workspace) =>
        workspace.workspaceId === workspaceId
          ? ({ ...workspace, activeAt: activeAt(latest) } as Workspace)
          : workspace,
      ),
    }));
  });
}

/** Unfolds `workspaceId`, so its sub-conversations' rows open their space and fade in. */
export function marksUnfold(workspaceId: string): void {
  flushSync(() => {
    useWorkspaceStore.getState().toggleFolded(workspaceId);
  });
}
