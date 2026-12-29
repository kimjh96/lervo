import { KeptChangesNotice } from "../KeptChangesNotice";
import { LeftFoldersNotice } from "../LeftFoldersNotice";
import { UnclosedConversationsNotice } from "../UnclosedConversationsNotice";
import { UnreadFoldersNotice } from "../UnreadFoldersNotice";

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
