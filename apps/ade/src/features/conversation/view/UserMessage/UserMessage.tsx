import type { ConversationItem } from "@lervo/session-host-contract";

import { attachedFiles } from "../../model/files";
import { laneOf } from "../../model/questions";
import { AnswerBubble } from "../AnswerBubble/AnswerBubble";
import { MessageFiles } from "../MessageFiles/MessageFiles";
import { MessageImages } from "../MessageImages/MessageImages";
import styles from "../message-lines.module.css";
import { MentionText } from "../../../agents";
import { useQuestions } from "../questions-context";

/**
 * The user's message in its bubble, with the images it carried and then the files it named above
 * its text (approved image mockup, "A"; file mockup, "A"; Lervo ADE sessions, "Images in a
 * message" and "Files in a message").
 */
export function UserMessage({
  item,
}: {
  item: Extract<ConversationItem, { kind: "user_message" }>;
}) {
  const answer = useQuestions().threads.answers.get(item.itemId);
  const images = item.images ?? [];
  const { text, paths } = attachedFiles(item.text);
  if (answer !== undefined && images.length === 0 && paths.length === 0)
    return (
      <AnswerBubble
        answer={answer}
        text={text}
        createdAtMs={item.createdAtMs}
        className={styles.user}
      />
    );
  if (images.length === 0 && paths.length === 0)
    return (
      <p className={styles.user}>
        <MentionText text={text} />
      </p>
    );
  return (
    <div className={styles.user}>
      {/* motion: A message arrives live */}
      {images.length === 0 ? null : (
        <MessageImages
          images={images}
          lane={laneOf(item.itemId)}
          alone={text.length === 0 && paths.length === 0}
        />
      )}
      {/* motion: A message arrives live */}
      {paths.length === 0 ? null : <MessageFiles paths={paths} />}
      {/* motion: A message arrives live */}
      {text.length === 0 ? null : (
        <p className={styles.userText}>
          <MentionText text={text} />
        </p>
      )}
    </div>
  );
}
