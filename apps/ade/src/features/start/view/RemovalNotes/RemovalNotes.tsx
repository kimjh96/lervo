import { KeptChangesNotice } from "../KeptChangesNotice/KeptChangesNotice";
import { LeftFoldersNotice } from "../LeftFoldersNotice/LeftFoldersNotice";
import { UnclosedConversationsNotice } from "../UnclosedConversationsNotice/UnclosedConversationsNotice";
import { UnreadFoldersNotice } from "../UnreadFoldersNotice/UnreadFoldersNotice";

/**
 * What a removal left, under the start card: the changes it kept, the folders it left, what is not
 * known, and the finished conversations Lervo could not remove.
 */
export function RemovalNotes() {
  return (
    <>
      <KeptChangesNotice />
      <LeftFoldersNotice />
      <UnreadFoldersNotice />
      <UnclosedConversationsNotice />
    </>
  );
}
