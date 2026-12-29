import { FileChip } from "@lervo/ui";

import { useFiles } from "../../../../ports";
import { baseName, fileBadge } from "../../../conversation";

/** A file of the project by its path in it, which shows in Finder when pressed. */
export function HookFile(props: { root: string; path: string }) {
  const files = useFiles();
  const name = baseName(props.path);
  const folder = props.path.split("/").slice(0, -1).join("/");
  const whole = `${props.root}/${props.path}`;
  return (
    <FileChip
      size="message"
      name={name}
      detail={folder}
      badge={fileBadge(name)}
      path={whole}
      onOpen={() => files.reveal(whole)}
    />
  );
}
