// The layout harness's fold (ADE design system, "States"): a `FoldMark` from @lervo/ui on the
// window's opaque color, so a reviewer can hold it down and see its target's fill lie under the
// caret in both modes.
import { FoldMark } from "@lervo/ui";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";

/** Shows one closed fold. */
export function fold(root: Root): void {
  flushSync(() => {
    root.render(
      <div
        style={{
          display: "flex",
          padding: "40px",
          background: "var(--color-surface-opaque)",
        }}
      >
        <FoldMark open={false} onToggle={() => undefined} />
      </div>,
    );
  });
}
