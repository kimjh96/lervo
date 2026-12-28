import tokens from "@lervo/design-tokens/tokens.json";
import styles from "../Catalog/Catalog.module.css";

export function Type() {
  return (
    <div className={styles.stack}>
      {Object.keys(tokens.type)
        .filter((role) => !role.startsWith("$"))
        .map((role) => (
          <p
            key={role}
            className={styles.typeSample}
            style={{
              fontFamily: role === "mono" ? "var(--font-family-mono)" : undefined,
              fontSize: `var(--type-${role}-size)`,
              fontWeight: `var(--type-${role}-weight)`,
              lineHeight: `var(--type-${role}-line-height)`,
            }}
          >
            <span className={styles.label}>type.{role}</span> Lervo keeps repository work durable
          </p>
        ))}
    </div>
  );
}
