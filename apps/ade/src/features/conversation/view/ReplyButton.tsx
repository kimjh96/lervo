import { useIntl } from "react-intl";

import { IconButton } from "../../../ui/IconButton";
import { ArrowUpIcon, StopIcon } from "../../../ui/icons";
import { Presence } from "../../../ui/Presence";
import styles from "./ReplyButton.module.css";

/**
 * The reply card's one button: send, or stop while the agent's turn can be stopped. Once shown, it
 * stays while the card can act, and its icon changes in place. Its place is held while it is gone,
 * so the field keeps its width and its text never reflows as the first letter brings the button or
 * the last takes it away; the button only fades (pli_3573d6f3).
 */
export function ReplyButton(props: {
  shown: boolean;
  stops: boolean;
  disabled: boolean;
  onStop: (() => void) | undefined;
}) {
  const intl = useIntl();
  const { stops } = props;
  return (
    <span className={styles.action}>
      <Presence dwell={false} as="span" held>
        {!props.shown ? null : (
          <IconButton
            round
            type={stops ? "button" : "submit"}
            disabled={props.disabled}
            label={
              stops
                ? intl.formatMessage({ id: "conversation.stop" })
                : intl.formatMessage({ id: "conversation.reply.send" })
            }
            icon={
              // The icon arrives with its button, so the circle never shows empty while it fades.
              // Typing or deleting the last letter swaps it at once, with no dwell.
              <Presence
                as="span"
                className={styles.icon}
                contentKey={stops ? "stop" : "send"}
                enterOnMount={false}
                dwell={false}
              >
                {stops ? <StopIcon size="lg" /> : <ArrowUpIcon size="lg" />}
              </Presence>
            }
            onClick={stops ? props.onStop : undefined}
          />
        )}
      </Presence>
    </span>
  );
}
