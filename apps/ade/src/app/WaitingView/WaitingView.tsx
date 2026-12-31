import { useIntl } from "react-intl";
import { SweepingWords } from "@lervo/ui";

import { MainView } from "../MainView";
import { TitleBar } from "../TitleBar";
import styles from "./WaitingView.module.css";

/**
 * What the main area shows once a conversation changed to has kept it waiting (ADE motion, "Changing
 * views"): the words alone, in its middle, on the surface a conversation has. The conversation's
 * header and reply card come with its rows, so nothing shows before it is settled. Only a
 * conversation makes a view wait.
 */
export function WaitingView() {
  const intl = useIntl();
  return (
    <MainView background="native">
      <TitleBar />
      <p className={styles.words} role="status">
        <SweepingWords>{intl.formatMessage({ id: "conversation.opening" })}</SweepingWords>
      </p>
    </MainView>
  );
}
