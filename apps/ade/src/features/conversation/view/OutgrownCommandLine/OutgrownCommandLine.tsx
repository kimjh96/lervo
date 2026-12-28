import type { ConversationItem } from "@lervo/session-host-contract";
import { FormattedMessage, FormattedNumber } from "react-intl";

import { Notice } from "../Notice/Notice";
import { outgrownCommandSentences } from "../notice-sentences";

type LervoNotice = Extract<ConversationItem, { kind: "lervo_notice" }>;

/** What the line says of the command; the sizes are in bytes. */
interface OutgrownCommand {
  readonly program: string;
  readonly bytes: number;
  readonly limitBytes: number;
  readonly ended: boolean;
}

/** A computer's memory is counted in powers of two, as macOS counts it, and called GB. */
const BYTES_PER_GIGABYTE = 1024 ** 3;

/** The command of a `command_outgrew_memory` notice, or null for any other or an incomplete one. */
export function outgrownCommandOf(item: LervoNotice): OutgrownCommand | null {
  if (item.code !== "command_outgrew_memory") return null;
  const { program, bytes, limitBytes, ended } = item.parameters;
  return typeof program === "string" &&
    typeof bytes === "number" &&
    typeof limitBytes === "number" &&
    typeof ended === "boolean"
    ? { program, bytes, limitBytes, ended }
    : null;
}

function Gigabytes({ bytes }: { bytes: number }) {
  return (
    <FormattedNumber
      value={bytes / BYTES_PER_GIGABYTE}
      minimumFractionDigits={1}
      maximumFractionDigits={1}
    />
  );
}

/**
 * The line of a command Lervo ended for the memory it took (ADR-0956), beside the command's own
 * failed line: without it the command seems to have failed by itself.
 */
export function OutgrownCommandLine({ code, command }: { code: string; command: OutgrownCommand }) {
  const sentence = command.ended ? outgrownCommandSentences.ended : outgrownCommandSentences.left;
  return (
    <Notice severity={sentence.severity}>
      <FormattedMessage
        {...sentence.message}
        values={{
          program: command.program,
          held: <Gigabytes bytes={command.bytes} />,
          limit: <Gigabytes bytes={command.limitBytes} />,
          code,
        }}
      />
    </Notice>
  );
}
