import { KeptChangesNotice } from "./KeptChangesNotice";
import { LeftFoldersNotice } from "./LeftFoldersNotice";
import { UnreadFoldersNotice } from "./UnreadFoldersNotice";

/** What a removal left, under the start card: the changes it kept, the folders it left, and what is not known. */
export function RemovalNotes() {
  return (
    <>
      <KeptChangesNotice />
      <LeftFoldersNotice />
      <UnreadFoldersNotice />
    </>
  );
}
