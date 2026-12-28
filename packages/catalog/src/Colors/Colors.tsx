import tokens from "@lervo/design-tokens/tokens.json";
import styles from "../Catalog/Catalog.module.css";

type Group = Record<string, unknown>;

/** The leaf token paths under `group`, such as `color.text.primary`. */
function paths(group: Group, prefix: string): string[] {
  return Object.entries(group).flatMap(([key, value]) => {
    if (key.startsWith("$") || value === null || typeof value !== "object") return [];
    return "$value" in value ? [`${prefix}.${key}`] : paths(value as Group, `${prefix}.${key}`);
  });
}

const property = (path: string) =>
  `--${path
    .split(".")
    .map((part) => part.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`))
    .join("-")}`;

export function Colors() {
  return (
    <div className={styles.swatches}>
      {paths(tokens.color as Group, "color").map((path) => (
        <figure key={path} className={styles.swatch}>
          <span className={styles.chip} style={{ background: `var(${property(path)})` }} />
          <figcaption>{path}</figcaption>
        </figure>
      ))}
    </div>
  );
}
