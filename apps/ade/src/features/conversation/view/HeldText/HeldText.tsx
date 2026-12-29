import { FormattedMessage } from "react-intl";

import { type ExchangeParameters, sentCount, sentWords } from "../exchange-values";

/** The messages held, and until when: the exchange budget frees up, or the loop resumes. */
export function HeldText({ parameters }: { parameters: ExchangeParameters }) {
  const values = { waiting: sentCount(parameters.waiting), reason: sentWords(parameters.reason) };
  return <FormattedMessage id="room.exchangeHeld" values={values} />;
}
