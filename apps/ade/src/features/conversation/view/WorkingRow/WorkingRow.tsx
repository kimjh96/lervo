import { useIntl } from "react-intl";

import type { BackgroundLine } from "../../model/background-line";
import type { LineAgent } from "../../model/working-line";
import styles from "./WorkingRow.module.css";
import { linePause } from "../messages";
import { StatusLine } from "../StatusLine/StatusLine";
import { useAnswerQuestion, useQuestions } from "../questions-context";
import type { RoomPause } from "../../model/room-pause";

/**
 * The status line's row above the reply card. It keeps its row, so the conversation never moves
 * as work starts or ends; away from the live end it fades out and leaves the focus order. While
 * nothing else is on the line, it says the loop the agents stand stopped in.
 */
export function WorkingRow(props: {
  line: readonly LineAgent[];
  background: BackgroundLine | null;
  /** The loop the agents stand stopped in, shown while no work runs. */
  paused: RoomPause | null;
  live: boolean;
}) {
  const intl = useIntl();
  // The agents whose questions wait in the card above the reply card are named by its tabs, so the
  // line leaves them out while the card shows.
  const { threads, askerOf } = useQuestions();
  const asking =
    useAnswerQuestion() === undefined
      ? []
      : threads.waiting.map((question) => askerOf(question.itemId) ?? "");
  const line = props.line.filter((agent) => !(agent.needsYou && asking.includes(agent.agentId)));
  return (
    <div className={styles.working} data-working-line="" inert={!props.live}>
      <StatusLine
        agents={line}
        background={props.background}
        pause={props.paused === null ? null : linePause(intl, props.paused)}
      />
    </div>
  );
}
