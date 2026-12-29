import { FormattedMessage } from "react-intl";
import { Presence } from "@lervo/ui";

import { AddedHooksNotice } from "../AddedHooksNotice/LazyAddedHooksNotice";
import { RemovalNotes } from "../RemovalNotes/LazyRemovalNotes";
import styles from "./StartNotes.module.css";

/**
 * The quiet notes under the start card: no repository to start in, a provider older than the
 * native conversation needs, what adding a project did with its provider hooks, and what a removed
 * workspace left: its kept changes and the folders Lervo did not remove.
 */
export function StartNotes(props: { noRepository: boolean; olderProvider: boolean }) {
  return (
    <>
      <Presence>
        {props.noRepository ? (
          <p className={styles.explain}>
            <FormattedMessage id="start.repository.none" />
          </p>
        ) : null}
      </Presence>
      <Presence>
        {props.olderProvider ? (
          <p className={styles.explain}>
            <FormattedMessage id="start.provider.older" />
          </p>
        ) : null}
      </Presence>
      <AddedHooksNotice />
      <RemovalNotes />
    </>
  );
}
