import type { ReactNode } from "react";

import styles from "./HookDetails.module.css";
import { HookFile } from "../HookFile/HookFile";

/** What stands under the added project's sentence: its files, then a paragraph for each fact. */
export function HookDetails(props: {
  root: string;
  paths: readonly string[];
  children: ReactNode;
}) {
  return (
    <div className={styles.details}>
      {/* motion: Fixed parts */}
      {props.paths.length === 0 ? null : (
        <div className={styles.files}>
          {props.paths.map((path) => (
            <HookFile key={path} root={props.root} path={path} />
          ))}
        </div>
      )}
      {props.children}
    </div>
  );
}
