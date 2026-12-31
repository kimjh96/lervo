import type { ConversationItem } from "@lervo/session-host-contract";

import { attachedFiles } from "../../model/message-files";
import { laneOf } from "../../model/questions";
import { AnswerBubble } from "../AnswerBubble";
import { MessageFiles } from "../MessageFiles";
import { MessageImages } from "../MessageImages";
import styles from "../message-lines.module.css";
import { MentionText } from "../../../agents";
import { useIsLate } from "../late-mentions";
import { useRowQuestion } from "../questions-context";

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
  const asked = useRowQuestion();
  const isLate = useIsLate();
  const images = item.images ?? [];
  const { text, paths } = attachedFiles(item.text);
  if (asked?.answer !== undefined && images.length === 0 && paths.length === 0)
    return (
      <AnswerBubble
        answer={asked.answer}
        askerId={asked.askerId}
        text={text}
        createdAtMs={item.createdAtMs}
        className={styles.user}
      />
    );
  if (images.length === 0 && paths.length === 0)
    return (
      <p className={styles.user}>
        <MentionText text={text} isLate={isLate} />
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
          <MentionText text={text} isLate={isLate} />
        </p>
      )}
    </div>
  );
}
