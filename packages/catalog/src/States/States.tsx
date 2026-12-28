import styles from "../Catalog/Catalog.module.css";

/** A fill that takes a step of the primary text color by `opacity.tint.hover`, as controls do. */
const step = (fill: string) =>
  `color-mix(in srgb, var(--color-text-primary) calc(var(--opacity-tint-hover) * 100%), ${fill})`;

/**
 * Each kind of control fill at rest and under the pointer, by the rule the components follow (ADE
 * design system, "States"): a quiet control takes the hover surface of what it sits on, and a
 * control with its own fill takes `opacity.tint.hover`. Held down, any of them keeps its hover
 * fill, so a press never changes a color.
 */
const STATES = [
  {
    name: "Quiet, window",
    rest: "transparent",
    hover: "var(--color-surface-hover)",
  },
  {
    name: "Quiet, filled",
    rest: "transparent",
    hover: "var(--color-surface-hover-filled)",
  },
  {
    name: "Secondary",
    rest: "var(--color-surface-hover-filled)",
    hover: "var(--color-surface-selected-filled)",
  },
  {
    name: "Accent",
    rest: "var(--color-accent)",
    hover: step("var(--color-accent)"),
  },
  {
    name: "Floating glass",
    rest: "var(--color-surface-floating)",
    hover: step("var(--color-surface-floating)"),
  },
] as const;

export function States() {
  return (
    <div className={styles.stack}>
      {STATES.map((row) => (
        <div key={row.name} className={styles.spaceRow}>
          <span className={styles.label}>{row.name}</span>
          <div className={styles.swatches}>
            {(
              [
                ["rest", row.rest],
                ["hover and held", row.hover],
              ] as const
            ).map(([state, fill]) => (
              <figure key={state} className={styles.swatch}>
                <span className={styles.chip} style={{ background: fill }} />
                <figcaption>{state}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
