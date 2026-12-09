// The motion harness's status ring scenes (ADE motion, "Working status"): an agent's ring as it
// works, needs the person, leaves work in the background, goes, and comes back, and a working or
// background ring that goes beside a ring at full strength, so the check can read the first against
// a ring that only fades, and rings that start working, or are drawn working, beside one that
// already breathes.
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
  // A working or background ring and a ring at full strength go together, so the first can be read
  // against a ring that only fades.
  rings: {
    width: 120,
    states: (["working", null, "background"] as const).map((tone) => () => (
      <span style={{ display: "flex", gap: "var(--space-24)" }}>
        <span data-mark="breathing">{ring(tone)}</span>
        <span data-mark="whole">{ring(tone === null ? null : "attention")}</span>
      </span>
    )),
  },
  // A ring that starts working while another breathes: the second starts later, so on a clock of
  // its own it would breathe out of step with the first (pli_673a6e24).
  "rings-in-step": {
    width: 120,
    states: (["attention", "working"] as const).map((late) => () => (
      <span style={{ display: "flex", gap: "var(--space-24)" }}>
        <span data-mark="first">{ring("working")}</span>
        <span data-mark="late">{ring(late)}</span>
      </span>
    )),
  },
  // Two rings above a breathing one start working in one change, so each could take up the other's
  // breath, which has not played yet, instead of the one that breathes (Bora, pli_e2774af5).
  "rings-start-together": {
    width: 160,
    states: (["attention", "working"] as const).map((late) => () => (
      <span style={{ display: "flex", gap: "var(--space-24)" }}>
        <span data-mark="one">{ring(late)}</span>
        <span data-mark="two">{ring(late)}</span>
        <span data-mark="first">{ring("working")}</span>
      </span>
    )),
  },
  // A ring that is drawn already working beside one that breathes, as a new agent's row is.
  "ring-mounts-in-step": {
    width: 120,
    states: [false, true].map((drawn) => () => (
      <span style={{ display: "flex", gap: "var(--space-24)" }}>
        <span data-mark="first">{ring("working")}</span>
        {drawn ? <span data-mark="late">{ring("working")}</span> : null}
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
