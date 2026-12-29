// The layout harness's conversation header (ADE craft rules, 12): the real `PaneHeader` holds the
// real `ConversationTitle` of a sub-conversation, so its parent, the chevron, and the title the
// person renames in place show as the app's header shows them, and `scripts/layout-title.mjs`
// measures where the title's fill reaches and presses inside its open field.
import type { WorkspaceSummary } from "@lervo/session-host-contract";
import { PaneHeader } from "@lervo/ui";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { useWorkspaceStore } from "../../src/features/workspaces/model";
import { ConversationTitle } from "../../src/features/workspace-header/view/ConversationTitle/ConversationTitle";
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

const PARENT = conversation("wsp_parent", "Release train");
const CHILD = conversation("wsp_child", "Fix the arrival count", PARENT.workspaceId);

/** Shows the sub-conversation's header, from a core that renames conversations or one that does not. */
export function title(root: Root, intl: IntlShape, renames: boolean): void {
  useWorkspaceStore.setState({
    workspaces: [PARENT, CHILD],
    advertisedCommands: renames ? ["workspace.rename"] : [],
  });
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={ADAPTERS}>
          <div style={{ width: "720px" }}>
            <PaneHeader title={<ConversationTitle workspace={CHILD} />} />
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}
