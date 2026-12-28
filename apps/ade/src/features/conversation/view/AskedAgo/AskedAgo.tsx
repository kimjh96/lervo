import { useEffect, useState } from "react";
import { FormattedMessage } from "react-intl";
import { spanOf } from "../../model/question-fates";

/** How often "Asked 2 hours ago" reads the clock: it moves by the minute at most. */
const TICK_MS = 30_000;

/** "Asked 2 hours ago", moving on while it shows. */
export function AskedAgo(props: { at: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const span = spanOf(Math.max(0, now - props.at));
  return <FormattedMessage id="conversation.question.askedAgo" values={{ ...span }} />;
}
