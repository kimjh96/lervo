import { KeptChangesNotice } from "../KeptChangesNotice/KeptChangesNotice";
import { LeftFoldersNotice } from "../LeftFoldersNotice/LeftFoldersNotice";
import { UnreadFoldersNotice } from "../UnreadFoldersNotice/UnreadFoldersNotice";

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
