// The views harness's page (ADE motion, "Changing views"). It mounts the main area's views with
// the real reply card and "Jump to latest" on glass, so a driver can change views and sample each
// frame of the crossing. `scripts/check-views.mjs` drives it in WebKit through `__views`.
//
// It lives outside `src`, as the catalog does: the app's own bundle never includes it.
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import {
  FloatingButton,
  InputCard,
  startMotionsOnTheirFrame,
  viewParts,
  ViewPresence,
} from "@lervo/ui";
import "../../../src/app/global.css";
import "@lervo/ui/motion.css";

/** The words the harness shows; a harness has no message catalog. */
const JUMP = "Jump to latest";
const ASK = "What should Lervo do?";

/** The views a driver can show: a start screen without glass, and conversations with it. */
type Name = "start" | "first" | "second" | "narrow";

/** A conversation: its words, and over them at the bottom the reply card on glass. */
function Conversation(props: { words: string; inset: string; jump?: boolean }) {
  return (
    <div style={{ position: "relative", flex: 1, background: "var(--color-surface-workspace)" }}>
      <p style={{ margin: "var(--space-24)" }}>{props.words.repeat(40)}</p>
      <div
        style={{
          position: "absolute",
          insetBlockEnd: "var(--space-12)",
          insetInline: props.inset,
          display: "grid",
          gap: "var(--space-8)",
          justifyItems: "center",
        }}
      >
        {props.jump === true ? <FloatingButton onClick={() => {}}>{JUMP}</FloatingButton> : null}
        <div style={{ justifySelf: "stretch" }}>
          <InputCard surface="floating" layout="line" onSubmit={() => {}}>
            <span>{props.words}</span>
          </InputCard>
        </div>
      </div>
    </div>
  );
}

const VIEWS: Record<Name, () => ReactNode> = {
  // As the start screen does, it fills the main area only to place what it holds.
  start: () => (
    <div style={{ display: "flex", flex: 1 }} {...viewParts}>
      <p style={{ margin: "auto" }}>{ASK}</p>
    </div>
  ),
  first: () => <Conversation words="Fix the flaky test. " inset="var(--space-24)" jump />,
  second: () => <Conversation words="Ship the release. " inset="var(--space-24)" />,
  narrow: () => <Conversation words="Read the logs. " inset="var(--space-48)" />,
};

startMotionsOnTheirFrame(document);
const root = createRoot(document.getElementById("root")!);

/** Shows a view at once, as choosing a workspace in the sidebar would. */
function show(view: Name): void {
  flushSync(() => {
    root.render(
      <div style={{ display: "flex", height: "100vh" }}>
        <ViewPresence view={view}>
          <div style={{ display: "flex", flex: 1, flexDirection: "column" }}>{VIEWS[view]()}</div>
        </ViewPresence>
      </div>,
    );
  });
}

(globalThis as { __views?: { show: typeof show } }).__views = { show };
