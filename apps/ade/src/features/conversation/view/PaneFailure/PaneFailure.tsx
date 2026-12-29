import { FloatingCard, InlineAlert, Presence } from "@lervo/ui";

import { ChunkFailure } from "../../../../chunks";
import type { OpenFailed } from "../../model/open-failure";
import { OpenFailure } from "../OpenFailure/OpenFailure";
import { usePartFailure } from "../parts";
import styles from "./PaneFailure.module.css";

/**
 * What the conversation could not do, floating over its top: opening it (`error`), before all
 * else, or loading a part it shows from its own chunk, whose text then stays plain and whose
 * pressed image opens nothing. The card is glass, so it rises by its glass and never fades by its
 * opacity (ADE motion, principle 13).
 *
 * It lies out of the conversation's flow: an open that fails again while the conversation shows must
 * not move the scroller, and with it every row the person reads, as the failure arrives or leaves
 * (rule_d49652619312c52a5e7b7958).
 */
export function PaneFailure(props: { error: OpenFailed | null }) {
  const { error } = props;
  const partFailure = usePartFailure();
  return (
    <div className={styles.failure}>
      <Presence arrival="rise">
        {error !== null ? (
          <FloatingCard className={styles.card}>
            <InlineAlert size="meta">
              <OpenFailure failure={error} />
            </InlineAlert>
          </FloatingCard>
        ) : partFailure !== null ? (
          <FloatingCard className={styles.card}>
            <ChunkFailure code={partFailure} size="meta" place="inline" />
          </FloatingCard>
        ) : null}
      </Presence>
    </div>
  );
}
