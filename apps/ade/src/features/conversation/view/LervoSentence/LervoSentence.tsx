import type { LervoCommandId, ToolDetail } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";

import { lervoCommandMessages } from "./lervo-command-messages";
import shared from "../tool-lines.module.css";
import styles from "../ToolLine/ToolLine.module.css";
import { FailedCall } from "../FailedCall/FailedCall";

type LervoCall = NonNullable<ToolDetail["lervo"]>;

const knows = (command: string): command is LervoCommandId =>
  Object.hasOwn(lervoCommandMessages, command);

/**
 * What Lervo did, in its own words, for a Lervo command the agent ran (approved mockup 3, "Lervo's
 * own work", 2026-11-25). The agent's tools read as code; this reads as a plain sentence a step
 * quieter. The name column already says "Lervo", so the sentence never says it again, nor
 * `lervo` (Mira, pli_4cd42f45): a failure and a command this app has no sentence for name the
 * command alone in the mono face, `workstream update`, and a failure says so at the line's end.
 */
export function LervoSentence(props: {
  lervo: LervoCall;
  failed: boolean;
  /** The flag as the shell line typed it (`readLervoShellLine`), never one the call only implies. */
  typedFlag?: string | undefined;
}) {
  const { lervo } = props;
  const command = <span className={shared.inlineCommand}>{lervo.command}</span>;
  let sentence;
  if (props.failed) sentence = <FailedCall command={lervo.command} typedFlag={props.typedFlag} />;
  else if (lervo.flag === "version")
    sentence = <FormattedMessage id="conversation.lervo.version" />;
  else if (lervo.flag === "help" && lervo.command === "")
    sentence = <FormattedMessage id="conversation.lervo.help.root" />;
  else if (lervo.flag === "help")
    sentence = <FormattedMessage id="conversation.lervo.help" values={{ command }} />;
  else if (knows(lervo.command))
    sentence = (
      <FormattedMessage
        {...lervoCommandMessages[lervo.command]}
        values={{
          hasSubject: lervo.subject === undefined ? "no" : "yes",
          subject: lervo.subject ?? "",
        }}
      />
    );
  else sentence = command;
  return <span className={styles.said}>{sentence}</span>;
}
