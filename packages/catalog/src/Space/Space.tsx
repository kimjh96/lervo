import tokens from "@lervo/design-tokens/tokens.json";
import styles from "../Catalog/Catalog.module.css";

export function Space() {
  return (
    <div className={styles.stack}>
      {Object.keys(tokens.space)
        .filter((step) => !step.startsWith("$"))
        .map((step) => (
          <div key={step} className={styles.spaceRow}>
            <span className={styles.label}>space.{step}</span>
            <span className={styles.bar} style={{ width: `var(--space-${step})` }} />
          </div>
        ))}
    </div>
  );
}
