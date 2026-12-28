import type { LervoCommandId, ToolDetail } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";

import { lervoCommandMessages } from "./lervo-command-messages";
import styles from "../ToolLine/ToolLine.module.css";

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
  const command = <span className={styles.inlineCommand}>{lervo.command}</span>;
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

/**
 * A failed call names what was typed after `lervo` in the mono face, its subcommand and its flag
 * as the line spells it, such as `work assign --help`, `-h`, or `--version`, since a past-tense
 * sentence would say that what failed happened. A help lookup the line only implies, a bare
 * `lervo` or a command group alone, adds no flag, and a bare `lervo` names nothing, as a tool line
 * with no subject does; its "failed" is at the line's end (Mira, pli_045b3140; Orin,
 * pli_d38f64de).
 */
function FailedCall(props: { command: string; typedFlag: string | undefined }) {
  const typed = [props.command, props.typedFlag ?? ""].filter((part) => part !== "").join(" ");
  return typed === "" ? null : <span className={styles.inlineCommand}>{typed}</span>;
}
