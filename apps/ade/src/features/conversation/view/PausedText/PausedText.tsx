import { FormattedMessage } from "react-intl";

import { type ExchangeParameters, sentWords, sentCount } from "../exchange-values";

/**
 * The stopped loop: who looped, how long, the messages it holds, and who decides. A core from
 * before loops sends only `turns` and `limit`, which reads as agents that stopped.
 */
export function PausedText({ parameters }: { parameters: ExchangeParameters }) {
  const values = {
    reason: sentWords(parameters.reason),
    agents: sentWords(parameters.agents),
    turns: sentCount(parameters.turns),
    limit: sentCount(parameters.limit),
    waiting: sentCount(parameters.waiting),
    decider: sentWords(parameters.decider),
  };
  return <FormattedMessage id="room.paused" values={values} />;
}
