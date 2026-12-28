import { FormattedMessage } from "react-intl";
import { type Notice } from "../StartFailedLine/start-failed";

/**
 * The words of an agent's start failure: "Haru could not start (error_during_execution)", then
 * the failures in a row.
 */
export function StartFailedText({
  parameters,
  agent,
}: {
  parameters: Notice["parameters"];
  agent: string;
}) {
  const values = {
    agent,
    code: String(parameters.code ?? ""),
    attempts: Number(parameters.attempts ?? 1),
  };
  if (values.attempts > 1) return <FormattedMessage id="room.startFailedAgain" values={values} />;
  return <FormattedMessage id="room.startFailed" values={values} />;
}
