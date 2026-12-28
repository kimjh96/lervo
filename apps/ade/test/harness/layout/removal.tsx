// The layout harness's conversation header (Lervo ADE sessions, "Retiring a workspace"). It mounts
// the real `WorkspaceHeader` beside a sidebar's width with a core that refuses every removal with
// one code, at once or when the check says so, so `scripts/layout-removal.mjs` removes the workspace
// and reads what the refusal moves and when it shows.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { WorkspaceHeader } from "../../../src/features/workspace-header/view/WorkspaceHeader/WorkspaceHeader";
import { type Workspace, useWorkspaceStore } from "../../../src/features/workspaces";
import { RequestFailure } from "../../../src/ports";
import { type Adapters, AdaptersProvider } from "../../../src/ports/context";

const WORKSPACE = {
  workspaceId: "wsp_layout",
  sessionId: "ses_layout",
  title: "Rename the settings page",
  branch: "lervo/rename-settings-0a1b2c",
} as unknown as Workspace;

/** Refuses the removal a held core was asked for. */
let refuseHeld = (): void => {};
export const refuse = (): void => refuseHeld();

/**
 * Shows the header afresh over a core that refuses to remove its workspace with `code`: at once, or
 * when `held`, once `refuse` is called.
 */
export function removal(root: Root, intl: IntlShape, code: string, held = false): void {
  const refusal = () => new RequestFailure("application_failed", { coreCode: code });
  const adapters = {
    host: {},
    lists: {},
    commands: {
      run: () =>
        held
          ? new Promise((_, reject) => {
              refuseHeld = () => reject(refusal());
            })
          : Promise.reject(refusal()),
    },
  } as unknown as Adapters;
  useWorkspaceStore.setState({
    workspaces: [WORKSPACE],
    advertisedCommands: ["workspace.retire"],
    selected: WORKSPACE.workspaceId,
  });
  flushSync(() => root.render(null));
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider value={adapters}>
          <div style={{ marginInlineStart: "var(--layout-sidebar-width)" }}>
            <WorkspaceHeader workspaceId={WORKSPACE.workspaceId} starting={null} />
            {/* Wordless: only the check presses it. */}
            <button type="button" data-elsewhere="" style={{ width: "40px", height: "20px" }} />
          </div>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}
