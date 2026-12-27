import type { ReactNode } from "react";
import { FileChip } from "@lervo/ui";

import { useFiles } from "../../../../ports";
import { baseName, extension } from "../../../conversation";
import styles from "./HookDetails.module.css";

/** A file of the project by its path in it, which shows in Finder when pressed. */
function HookFile(props: { root: string; path: string }) {
  const files = useFiles();
  const name = baseName(props.path);
  const folder = props.path.split("/").slice(0, -1).join("/");
  const whole = `${props.root}/${props.path}`;
  return (
    <FileChip
      size="message"
      name={name}
      detail={folder}
      badge={extension(name).toUpperCase()}
      path={whole}
      onOpen={() => files.reveal(whole)}
    />
  );
}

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
