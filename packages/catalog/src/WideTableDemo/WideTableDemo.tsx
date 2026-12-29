import { WideBlock } from "@lervo/ui";

import styles from "./WideTableDemo.module.css";

/** A table wider than its place, which has no fill, so its row lines fade with its words. */
export function WideTableDemo() {
  return (
    <div className={styles.place}>
      <WideBlock>
        <table className={styles.table}>
          <tbody>
            {["Conversation scroll", "Release notes"].map((name) => (
              <tr key={name}>
                <td>{name}</td>
                <td>3 checks passed</td>
                <td>1 file changed, not committed</td>
              </tr>
            ))}
          </tbody>
        </table>
      </WideBlock>
    </div>
  );
}
