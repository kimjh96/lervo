import { FileChip } from "@lervo/ui";

/** A folder: its name over the folder it is in, and the whole path as its tooltip. */
export function FolderChipDemo() {
  return (
    <FileChip
      size="message"
      folder
      name="fix-the-build"
      detail="web"
      badge=""
      path="/Users/lervo/worktrees/web/fix-the-build"
      onOpen={() => undefined}
    />
  );
}
