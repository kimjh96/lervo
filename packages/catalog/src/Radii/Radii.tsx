import tokens from "@lervo/design-tokens/tokens.json";
import styles from "../Catalog/Catalog.module.css";

export function Radii() {
  return (
    <div className={styles.swatches}>
      {Object.keys(tokens.radius)
        .filter((name) => !name.startsWith("$"))
        .map((name) => (
          <figure key={name} className={styles.swatch}>
            <span className={styles.chip} style={{ borderRadius: `var(--radius-${name})` }} />
            <figcaption>radius.{name}</figcaption>
          </figure>
        ))}
    </div>
  );
}
