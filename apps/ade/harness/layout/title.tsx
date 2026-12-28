// The layout harness's conversation header (ADE craft rules, 12): the real `WorkspaceHeader` of a
// sub-conversation beside a sidebar's width, so its parent, the chevron, the title the person
// renames in place, and the controls after them share the line as in the app, and
// `scripts/layout-title.mjs` measures where the title's fill reaches, how two long titles share the
// line, and presses inside the open field.
import type { WorkspaceSummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { useWorkspaceStore } from "../../src/features/workspaces/model";
import { WorkspaceHeader } from "../../src/features/workspace-header/view/WorkspaceHeader/WorkspaceHeader";
import { type Adapters, AdaptersProvider } from "../../src/ports/context";

/** Adapters that do nothing: the harness renames nothing anywhere. */
const quiet: unknown = new Proxy(() => "", {
  get: (_target, key) => (key === "then" ? undefined : quiet),
  apply: () => "",
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => quiet });

const conversation = (
  workspaceId: string,
  title: string,
  parentWorkspaceId?: string,
): WorkspaceSummary => ({
  workspaceId,
  projectId: "prj_one",
  repositoryName: "prj_one",
  branch: workspaceId,
  title,
  provider: "claude",
  conversationMode: "native",
  sessionId: `ses_${workspaceId}`,
  preparedAt: "2026-12-08T00:00:00.000Z",
  ...(parentWorkspaceId === undefined ? {} : { parentWorkspaceId }),
});

const PARENT = "wsp_parent";
const CHILD = "wsp_child";

/** The titles of the conversation and its parent, null for a conversation without one, and whether the core renames conversations. */
interface Titles {
  parent?: string | null;
  own?: string;
  renames?: boolean;
}

/** Lists the conversations, which the header on screen shows as the app's list changes it. */
export function titles(shown: Titles = {}): void {
  const { parent = "Release train", own = "Fix the arrival count", renames = true } = shown;
  useWorkspaceStore.setState({
    workspaces: [
      ...(parent === null ? [] : [conversation(PARENT, parent)]),
      conversation(CHILD, own, PARENT),
    ],
    advertisedCommands: renames ? ["workspace.rename"] : [],
    selected: CHILD,
  });
}

/** Shows the sub-conversation's header afresh. */
export function title(root: Root, intl: IntlShape, shown?: Titles): void {
  titles(shown);
  flushSync(() => root.render(null));
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={ADAPTERS}>
          <div style={{ marginInlineStart: "var(--layout-sidebar-width)" }}>
            <WorkspaceHeader workspaceId={CHILD} starting={null} />
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}
