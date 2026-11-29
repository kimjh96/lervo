import { type ReactNode, useEffect } from "react";
import { FormattedMessage, useIntl } from "react-intl";

import { motion } from "../../../design/generated/motion";
import { useHostReplacement } from "../../../ports";
import { Presence } from "../../../ui/Presence";
import { Waiting } from "../../../ui/Waiting";
import { type HostUpdate, type HostUpdateReason, useConnectionStore } from "../model/store";
import { restartHost, settleHostUpdate } from "../model/update";
import { RestartOffer } from "./RestartOffer";
import styles from "./UpdateNotice.module.css";

/**
 * Offers to restart a session host that an older Lervo started, or one whose resident core still
 * runs the CLI from before an upgrade, under the connection status. It says what restarting ends
 * before the user chooses it. Pressing Restart makes the offer leave at
 * once; a restart slow enough to need it says that it is running, and then one line says that it
 * is done, since nothing else on screen shows it, before the notice fades out.
 */
export function HostUpdateNotice() {
  const update = useConnectionStore((store) => store.update);
  useEffect(() => {
    if (update.kind !== "restarted") return;
    const timer = setTimeout(settleHostUpdate, motion.settleMs);
    return () => clearTimeout(timer);
  }, [update.kind]);
  // One place: the offer, a slow restart's wait, and the result replace one another, and the
  // last one fades out (motion, "Changing in place").
  const shown =
    update.kind === "restarting" ? "wait" : update.kind === "restarted" ? "done" : "offer";
  return (
    <Presence contentKey={shown} align="end">
      {update.kind === "none" ? null : <Notice update={update} />}
    </Presence>
  );
}

/** The offer's sentence for each reason the restart brings something newer. */
const availableMessage: Readonly<Record<HostUpdateReason, ReactNode>> = {
  host: <FormattedMessage id="connection.update.available" />,
  core: <FormattedMessage id="connection.update.coreOutdated" />,
};

function Notice(props: { update: Exclude<HostUpdate, { kind: "none" }> }) {
  const intl = useIntl();
  const replacement = useHostReplacement();
  const { update } = props;
  if (update.kind === "restarting")
    return (
      <div className={styles.notice}>
        <Waiting label={intl.formatMessage({ id: "connection.update.restarting" })} />
      </div>
    );
  if (update.kind === "restarted")
    return (
      <div className={styles.notice} role="status">
        <p className={styles.text}>
          <FormattedMessage id="connection.update.restarted" />
        </p>
      </div>
    );
  // Pressing Restart answers at once: the offer leaves.
  return (
    <RestartOffer
      sentenceKey={update.kind === "failed" ? update.kind : `${update.kind}:${update.reason}`}
      sentence={
        /* motion: Changing in place */
        update.kind === "failed" ? (
          <FormattedMessage id="connection.update.failed" values={{ code: update.code }} />
        ) : (
          availableMessage[update.reason]
        )
      }
      onRestart={() => void restartHost(replacement)}
    />
  );
}
