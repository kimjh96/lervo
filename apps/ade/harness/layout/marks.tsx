// The layout harness's marks that end on their own fades (ADE motion, "Coming and going" and
// "Moving a row"). It shows the launch view as `index.html` draws it over the real sidebar list,
// so `scripts/layout-marks.mjs` can leave the launch view, pin a row, and unfold a conversation
// while the first frame comes late, and read whether each fade ran to its end.
import { Fragment, type ReactNode, useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import "../../src/app/launch.css";
import { useLaunchViewLeaves } from "../../src/app/launch";
import { useWorkspaceStore, type Workspace, WorkspaceList } from "../../src/features/workspaces";
import { type Adapters, AdaptersProvider } from "../../src/ports";

/** Every adapter the list reaches: a call does nothing, and anything it hands back does too. */
const NOTHING: unknown = new Proxy(() => undefined, { get: () => NOTHING });

const PROJECT = "prj_marks";

const conversation = (workspaceId: string, parentWorkspaceId?: string): Workspace =>
  ({
    workspaceId,
    title: workspaceId.slice(4),
    branch: workspaceId,
    projectId: PROJECT,
    repositoryName: "lervo",
    sessions: [],
    ...(parentWorkspaceId === undefined ? {} : { parentWorkspaceId }),
  }) as unknown as Workspace;

/** Three conversations, the first with two sub-conversations folded under it. */
const CONVERSATIONS = [
  conversation("wsp_parent"),
  conversation("wsp_sub_one", "wsp_parent"),
  conversation("wsp_sub_two", "wsp_parent"),
  conversation("wsp_second"),
  conversation("wsp_third"),
];

/** The launch view, drawn outside React as `index.html` draws it before any script runs. */
function Launch(props: { launched: boolean }) {
  useLayoutEffect(() => {
    if (document.getElementById("launch") !== null) return;
    const view = document.createElement("div");
    view.id = "launch";
    view.className = "launch";
    view.textContent = "Lervo";
    document.body.append(view);
  }, []);
  useLaunchViewLeaves(props.launched);
  return null;
}

/** How many times the list was shown: each showing mounts it anew, so no scene inherits a move. */
let shown = 0;

function render(root: Root, intl: IntlShape, children: ReactNode): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={NOTHING as Adapters}>
          <Fragment key={shown}>
            <div style={{ width: "260px" }}>
              <WorkspaceList projectId={PROJECT} />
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
  document.getElementById("launch")?.remove();
  shown += 1;
  render(root, intl, <Launch launched={false} />);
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

/** Unfolds `workspaceId`, so its sub-conversations' rows open their space and fade in. */
export function marksUnfold(workspaceId: string): void {
  flushSync(() => {
    useWorkspaceStore.getState().toggleFolded(workspaceId);
  });
}
