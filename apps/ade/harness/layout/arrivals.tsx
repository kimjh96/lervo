// The layout harness's sidebar list (ADE motion, "Live changes move; loaded content does not"). It
// loads two projects' conversations through the real `reloadWorkspaces`, so a later load brings an
// arrival as the app's does, and shows the real `WorkspaceList` for one project at a time, so
// `scripts/layout-arrivals.mjs` switches projects and back and counts the arrival fades.
import type { WorkspaceSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { reloadWorkspaces, useWorkspaceStore } from "../../src/features/workspaces/model";
import { WorkspaceList } from "../../src/features/workspaces/view/WorkspaceList/WorkspaceList";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";
import type { ApplicationCommands } from "../../src/ports/session-host";

/** Adapters that do nothing: the harness sends nothing anywhere. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => quiet });

const conversation = (workspaceId: string, projectId: string, title: string): WorkspaceSummary => ({
  workspaceId,
  projectId,
  repositoryName: projectId,
  branch: workspaceId,
  title,
  provider: "claude",
  conversationMode: "native",
  sessionId: `ses_${workspaceId}`,
  preparedAt: "2026-12-08T00:00:00.000Z",
});

/** The first load: one conversation in each project. */
const LOADED = [
  conversation("wsp_one", "prj_one", "Loaded in one"),
  conversation("wsp_two", "prj_two", "Loaded in two"),
];
/** A later load, while the person watches project one: a conversation arrives there. */
const ARRIVED = [conversation("wsp_new", "prj_one", "Arrived in one"), ...LOADED];

/** The core's lists, as the latest load answers them. */
let listed: readonly WorkspaceSummary[] = LOADED;
const commands = {
  run: (name: string) =>
    Promise.resolve(
      name === "workspace.list" ? { workspaces: listed, commands: [] } : { repositories: [] },
    ),
} as unknown as ApplicationCommands;

/** Shows the list of `projectId`. */
function show(root: Root, intl: IntlShape, projectId: string): void {
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={ADAPTERS}>
          <div style={{ width: "260px", height: "600px", display: "flex" }}>
            <WorkspaceList newWorkShown projectId={projectId} connected />
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}

/** The scene's steps, each the app's own. */
export function arrivals(root: Root, intl: IntlShape) {
  return {
    /** Loads the first lists, which bring history and no arrival, and shows project one. */
    load: async () => {
      useWorkspaceStore.setState({ workspaces: [], loaded: false, arrived: new Set() });
      listed = LOADED;
      await reloadWorkspaces(commands);
      show(root, intl, "prj_one");
    },
    /** Loads again with a new conversation in project one, which arrives. */
    arrive: async () => {
      listed = ARRIVED;
      await reloadWorkspaces(commands);
    },
    show: (projectId: string) => show(root, intl, projectId),
  };
}
