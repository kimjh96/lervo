import { FormattedMessage } from "react-intl";

import { type ExchangeParameters, sentWords, sentCount } from "../exchange-values";

/** Who resumed the exchange, and the messages it released. */
export function ResumedText({ parameters }: { parameters: ExchangeParameters }) {
  const values = { by: sentWords(parameters.by), released: sentCount(parameters.released) };
  return <FormattedMessage id="room.exchangeResumed" values={values} />;
}
