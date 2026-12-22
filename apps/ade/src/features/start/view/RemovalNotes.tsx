import { KeptChangesNotice } from "./KeptChangesNotice";
import { LeftFoldersNotice } from "./LeftFoldersNotice";

/** What a removal left, under the start card: the changes it kept, then the folders it left. */
export function RemovalNotes() {
  return (
    <>
      <KeptChangesNotice />
      <LeftFoldersNotice />
    </>
  );
}
