// The layout harness's two disclosures (ADE motion, "Disclosure"; pli_d07508c0). It mounts the real
// `ProjectSwitcher` as wide as the sidebar, with three projects, and a real finished tool line with
// a diff to open, each in a `data-disclosure` box, so `scripts/layout-disclosures.mjs` can open and
// close both and compare their caret, space, and fade at the same moments.
import type { RepositorySummary } from "@lervo/session-host-contract";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import { ToolLine } from "../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../src/features/conversation/view/ToolLinesProvider";
import { ProjectSwitcher, useProjectStore } from "../../src/features/projects";
import { useWorkspaceStore } from "../../src/features/workspaces";
import { type Adapters, AdaptersProvider } from "../../src/ports";

/** Every adapter the switcher reaches: a call does nothing, and anything it hands back does too. */
const NOTHING: unknown = new Proxy(() => undefined, {
  get: (_target, key) => (key === "then" ? undefined : NOTHING),
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => NOTHING });

const PROJECTS: RepositorySummary[] = [
  { projectId: "prj_one", name: "lervo" },
  { projectId: "prj_two", name: "orca" },
  { projectId: "prj_three", name: "website" },
];

/** The conversation the tool line belongs to; one object, so its opened line persists. */
const LINES = {};

/** Shows the switcher, closed, over the tool line, closed. */
export function disclosures(root: Root, intl: IntlShape): void {
  useWorkspaceStore.setState({
    repositories: PROJECTS,
    workspaces: [],
    statuses: {},
    // The core answers project commands, so the open list ends with "Add project".
    advertisedCommands: ["project.rename"],
  });
  useProjectStore.setState({ selected: "prj_one", expanded: false, renaming: null, failure: null });
  flushSync(() => {
    root.render(
      <RawIntlProvider value={intl}>
        <AdaptersProvider adapters={ADAPTERS}>
          <div style={{ width: "260px" }} data-disclosure="projects">
            <ProjectSwitcher />
          </div>
          <ToolLinesProvider conversation={LINES} opened={[]}>
            <div style={{ width: "520px" }} data-disclosure="tool">
              <ToolLine
                item={{
                  kind: "tool_activity",
                  itemId: "itm_disclosure",
                  createdAtMs: 1,
                  state: "complete",
                  tool: {
                    name: "Edit",
                    status: "succeeded",
                    calls: 1,
                    detail: {
                      subject: { kind: "path", text: "src/login.ts" },
                      counts: { added: 2, removed: 2 },
                      preview: {
                        format: "diff",
                        lines: [
                          "@@ -3,2 +3,2 @@",
                          "-export const maximum = 64;",
                          "-export const window = 60;",
                          "+export const maximum = 1024;",
                          "+export const window = 300;",
                        ],
                        omittedLines: 0,
                        omittedAt: 0,
                      },
                    },
                  },
                }}
              />
            </div>
          </ToolLinesProvider>
        </AdaptersProvider>
      </RawIntlProvider>,
    );
  });
}
