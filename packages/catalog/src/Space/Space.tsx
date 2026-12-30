import tokens from "@lervo/design-tokens/tokens.json";
import rows from "../labelled-rows.module.css";
import styles from "./Space.module.css";

export function Space() {
  return (
    <div className={rows.stack}>
      {Object.keys(tokens.space)
        .filter((step) => !step.startsWith("$"))
        .map((step) => (
          <div key={step} className={rows.spaceRow}>
            <span className={rows.label}>space.{step}</span>
            <span className={styles.bar} style={{ width: `var(--space-${step})` }} />
          </div>
        ))}
    </div>
  );
}
