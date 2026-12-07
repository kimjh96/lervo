// The motion harness's status ring scenes (ADE motion, "Working status"): an agent's ring as it
// works, needs the person, leaves work in the background, and goes, and a working ring that goes
// beside a ring at full strength, so the check can read the first against a ring that only fades.
import type { ComponentProps, ReactNode } from "react";

import { StatusRing } from "@lervo/ui";

export const RING_SCENES: Record<
  string,
  { readonly width: number; readonly states: readonly (() => ReactNode)[] }
> = {
  ring: {
    width: 120,
    states: (["working", "attention", "background", null] as const).map((tone) => () => ring(tone)),
  },
  // A working ring and a ring at full strength go together, so the first can be read against a
  // ring that only fades.
  rings: {
    width: 120,
    states: (["working", null] as const).map((tone) => () => (
      <span style={{ display: "flex", gap: "var(--space-24)" }}>
        <span data-mark="breathing">{ring(tone)}</span>
        <span data-mark="whole">{ring(tone === null ? null : "attention")}</span>
      </span>
    )),
  },
};

function ring(tone: ComponentProps<typeof StatusRing>["tone"]): ReactNode {
  return (
    <StatusRing tone={tone} label={tone}>
      <span
        style={{
          display: "block",
          width: "var(--size-mark-sm)",
          height: "var(--size-mark-sm)",
          borderRadius: "var(--radius-full)",
          background: "var(--color-text-tertiary)",
        }}
      />
    </StatusRing>
  );
}
