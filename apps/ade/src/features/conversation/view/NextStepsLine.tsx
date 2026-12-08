import { FormattedMessage, useIntl } from "react-intl";
import { Presence } from "@lervo/ui";

import { useAgentStore } from "../../agents";
import { shortItem } from "../model/backed-work";
import { type NamedSteps, type NextStep, stepRead } from "../model/next-steps";
import { BackedMention } from "./BackedMention";
import { useBackedWorkReader, useReadsPeople } from "./mention-judgment";
import styles from "./NextStepsLine.module.css";

/**
 * The place of a turn's next steps under its last agent message. The line comes when the turn ends
 * and opens its space as a disclosure; a row that mounts with it shows it at once.
 */
export function NextStepsPlace(props: { named: NamedSteps | undefined }) {
  const { named } = props;
  return (
    <Presence enterOnMount={false}>
      {named === undefined || named.steps.length === 0 ? null : <NextStepsLine named={named} />}
    </Presence>
  );
}

/**
 * The records a turn named as its next steps, under its last agent message (Mira's mockup,
 * pli_64502687): a quiet "Next", then each record as a backed name's pill that opens its work. A
 * record the agent holds reads as its title, one it gave out as who holds it and the title, and one
 * it left with the person as "You" and the title. A turn
 * that named none shows nothing: whether a turn promised work it never recorded is Lervo's turn
 * check, not a line under every turn.
 */
function NextStepsLine(props: { named: NamedSteps }) {
  const { named } = props;
  const intl = useIntl();
  const read = useBackedWorkReader();
  const readsPeople = useReadsPeople();
  const agents = useAgentStore((store) => store.agents);
  const nameOf = (agentId: string) =>
    agents.find((agent) => agent.agentId === agentId)?.displayName ??
    intl.formatMessage({ id: "conversation.mention.someAgent" });
  const textOf = (step: NextStep) => {
    // A core before the title names no one, so its value reads as the record's short number alone.
    if (step.title === null) return shortItem(step.itemId);
    const { title } = step;
    if (step.holderId === null)
      return intl.formatMessage({ id: "conversation.next.yours" }, { title });
    return step.holderId === named.sender
      ? title
      : intl.formatMessage(
          { id: "conversation.next.given" },
          { agent: nameOf(step.holderId), title },
        );
  };
  return (
    <p className={styles.next}>
      <span className={styles.label}>
        <FormattedMessage id="conversation.next.word" />
      </span>
      {named.steps.map((step) => {
        const text = textOf(step);
        const backed = stepRead(step, named, readsPeople);
        // A value that names no one, a record a person gave or holds from a core that cannot read
        // people, or a core that cannot read records stays words.
        return read === null || backed === null ? (
          <span key={step.itemId} className={styles.step}>
            {text}
          </span>
        ) : (
          <BackedMention
            key={step.itemId}
            name={text}
            label={text}
            backed={backed}
            read={read}
            className={styles.step}
          />
        );
      })}
    </p>
  );
}
