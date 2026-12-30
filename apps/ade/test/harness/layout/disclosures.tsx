// The layout harness's disclosures (ADE motion, "Disclosure"; pli_eea2a672). It mounts each view that
// opens in place, closed, in a `data-disclosure` box, so `scripts/layout-disclosures.mjs` can open
// and close them all and compare their caret, space, and fade: the project list, a tool line, a
// failed command, a notice the interface has no words for, the words after a held answer, the
// sidebar footer, and an unsure message, whose beginning shows while it is closed.
import type { RepositorySummary } from "@lervo/session-host-contract";
import { type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";
import { type IntlShape, RawIntlProvider } from "react-intl";

import type { Notice } from "../../../src/features/connection/model/notices";
import { loadNoticeDetails } from "../../../src/features/connection/view/NoticeDetail";
import { NoticeLines } from "../../../src/features/connection/view/NoticeLines";
import { FailureLine } from "../../../src/features/conversation/view/FailureLine";
import { HeldMessage } from "../../../src/features/conversation/view/HeldMessage";
import { ToolLine } from "../../../src/features/conversation/view/ToolLine";
import { ToolLinesProvider } from "../../../src/features/conversation/view/ToolLinesProvider";
import { UnknownNotice } from "../../../src/features/conversation/view/UnknownNotice";
import { UnsureMessage } from "../../../src/features/conversation/view/UnsureMessage";
import { WholeMessages } from "../../../src/features/conversation/view/whole-messages";
import { ProjectSwitcher, useProjectStore } from "../../../src/features/projects";
import { useWorkspaceStore } from "../../../src/features/workspaces";
import { type Adapters, AdaptersProvider } from "../../../src/ports";

/** Every adapter the switcher reaches: a call does nothing, and anything it hands back does too. */
const NOTHING: unknown = new Proxy(() => undefined, {
  get: (_target, key) => (key === "then" ? undefined : NOTHING),
});
const ADAPTERS = new Proxy({} as Adapters, { get: () => NOTHING });

const PROJECTS = [
  { projectId: "prj_one", name: "lervo" },
  { projectId: "prj_two", name: "orca" },
  { projectId: "prj_three", name: "website" },
] as RepositorySummary[];

const EMPTY: Notice = { kind: "knowledgeEmpty" };
const UNREAD: Notice = { kind: "attentionUnread", codes: ["core_unreachable"] };

/** What a held message says; a harness has no message catalog. */
const CLOSING = "Recorded the review.";

/** Long enough to run past the two lines a closed message shows. */
const LONG = "Move the release notes into the changelog and keep every heading. ".repeat(4);

function Footer() {
  const [open, setOpen] = useState(false);
  return (
    <NoticeLines
      line={{ top: EMPTY, more: 1, counted: [EMPTY, UNREAD] }}
      open={open}
      onToggle={() => setOpen(!open)}
      onAction={() => undefined}
    />
  );
}

const VIEWS: readonly (readonly [name: string, width: number, view: ReactNode])[] = [
  [
    "tool",
    520,
    <ToolLine
      key="tool"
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
            counts: { added: 1, removed: 1 },
            preview: {
              format: "diff",
              lines: ["@@ -3 +3 @@", "-export const window = 60;", "+export const window = 300;"],
              omittedLines: 0,
              omittedAt: 0,
            },
          },
        },
      }}
    />,
  ],
  ["projects", 260, <ProjectSwitcher key="projects" />],
  [
    "failure",
    520,
    <FailureLine
      key="failure"
      failure={{ id: "notice.unknown", code: "core_timeout", parameters: { ms: 30 }, key: "one" }}
    />,
  ],
  ["notice", 520, <UnknownNotice key="notice" line="n1" code="room_from_a_newer_core" />],
  [
    "held",
    520,
    <HeldMessage key="held" first line="h1" count={2}>
      <p>{CLOSING}</p>
    </HeldMessage>,
  ],
  ["footer", 260, <Footer key="footer" />],
  ["unsure", 320, <UnsureMessage key="unsure" line="u1" text={LONG} message={undefined} />],
];

/** The conversation the lines belong to; one object, so what is opened stays open. */
const CONVERSATION = {};

/** Shows every disclosure, closed, and resolves once each can open at a press. */
export async function disclosures(root: Root, intl: IntlShape): Promise<void> {
  await loadNoticeDetails();
  useWorkspaceStore.setState({ repositories: PROJECTS, workspaces: [], statuses: {} });
  useProjectStore.setState({ selected: "prj_one", expanded: false, renaming: null });
  flushSync(() => {
    root.render(
      <AdaptersProvider value={ADAPTERS}>
        <RawIntlProvider value={intl}>
          <WholeMessages value={undefined}>
            <ToolLinesProvider conversation={CONVERSATION}>
              <div style={{ display: "grid", gap: "var(--space-16)" }}>
                {VIEWS.map(([name, width, view]) => (
                  <div key={name} style={{ width: `${String(width)}px` }} data-disclosure={name}>
                    {view}
                  </div>
                ))}
              </div>
            </ToolLinesProvider>
          </WholeMessages>
        </RawIntlProvider>
      </AdaptersProvider>,
    );
  });
}
