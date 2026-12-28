import type { AgentSummary } from "@lervo/session-host-contract";
import { FormattedMessage } from "react-intl";
import { Button, Presence } from "@lervo/ui";

import { ProfileNote } from "../ProfileNote/ProfileNote";
import { ProfileSection } from "../ProfileSection/ProfileSection";
import styles from "./PauseSection.module.css";

/**
 * Pausing an agent from its profile (Lervo ADE agents, "The profile"): "Pause agent" sets it
 * suspended, "Resume agent" lets it work again, and the line under them says what pausing does.
 * Retiring cannot be undone, so the profile does not offer it.
 */
export function PauseSection(props: { agent: AgentSummary; onChange: (paused: boolean) => void }) {
  const paused = props.agent.status === "suspended";
  return (
    <ProfileSection>
      <div className={styles.actions}>
        <Button variant="secondary" onClick={() => props.onChange(!paused)}>
          <Presence
            dwell={false}
            as="span"
            className={styles.label}
            contentKey={paused ? "resume" : "pause"}
          >
            {paused ? (
              <FormattedMessage id="agents.profile.resume" />
            ) : (
              <FormattedMessage id="agents.profile.pause" />
            )}
          </Presence>
        </Button>
      </div>
      <Presence dwell={false} contentKey={paused ? "paused" : "active"}>
        {paused ? (
          <ProfileNote>
            <FormattedMessage id="agents.profile.paused" />
          </ProfileNote>
        ) : (
          <ProfileNote>
            <FormattedMessage id="agents.profile.pauseNote" />
          </ProfileNote>
        )}
      </Presence>
    </ProfileSection>
  );
}
