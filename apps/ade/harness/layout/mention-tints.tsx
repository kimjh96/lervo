// The layout harness's mention tints (ADE design system, "States"): a backed and an unsent `Mention`
// from @lervo/ui side by side, on the window's opaque color, the darkest backdrop a
// conversation has, so `scripts/layout-mention-tints.mjs` can hold each down and read its tint and the
// words' contrast in both modes.
import { Mention } from "@lervo/ui";
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";

/** The names, a fixture rather than interface text. */
const BACKED = "@Bora";
const UNSENT = "@Mira";

/** Shows one backed and one unsent mention side by side. */
export function mentionTints(root: Root): void {
  flushSync(() => {
    root.render(
      <p
        style={{
          display: "flex",
          gap: "8px",
          padding: "40px",
          background: "var(--color-surface-opaque)",
          color: "var(--color-text-primary)",
        }}
      >
        <Mention tone="backed" expanded={false} onPress={() => undefined}>
          {BACKED}
        </Mention>
        <Mention tone="unsent" expanded={false} onPress={() => undefined}>
          {UNSENT}
        </Mention>
      </p>,
    );
  });
}
