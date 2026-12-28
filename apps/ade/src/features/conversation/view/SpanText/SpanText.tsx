import { FormattedMessage } from "react-intl";
import { spanOf } from "../../model/question-fates";

/** A span of time as a person reads it, such as "2 hours". */
export function SpanText(props: { ms: number }) {
  const span = spanOf(props.ms);
  return <FormattedMessage id="conversation.question.span" values={{ ...span }} />;
}
