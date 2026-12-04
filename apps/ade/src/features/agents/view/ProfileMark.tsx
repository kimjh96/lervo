import type { AgentSummary } from "@lervo/session-host-contract";
import { type MouseEvent, useState } from "react";
import { useIntl } from "react-intl";

import {
  useApplicationCommands,
  useChoosers,
  useFiles,
  useImages,
  useProjectMemory,
} from "../../../ports";
import { PopoverMenu } from "../../../ui/PopoverMenu";
import { chooseAgentMark, clearAgentMark } from "../model/marks";
import { AgentMark } from "./AgentMark";
import styles from "./AgentProfile.module.css";

/**
 * The agent's mark at the head of its profile. Where the core sets marks, it is a button: an agent
 * without an image opens the image panel at once, and one with an image offers to change or
 * remove it in the interface's menu, which hangs from the mark (ADE craft rules, 10), as a
 * project's mark does. `run` reports a change's failure on the profile.
 */
export function ProfileMark(props: {
  agent: AgentSummary;
  projectId: string;
  editable: boolean;
  run: (change: () => Promise<void>) => void;
}) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const dependencies = {
    commands,
    images: useImages(),
    memory: useProjectMemory(),
    files: useFiles(),
    choosers: useChoosers(),
  };
  const [menu, setMenu] = useState<{ rect: DOMRect; byKey: boolean } | null>(null);
  const { agent, projectId, run } = props;
  const label = intl.formatMessage(
    { id: "agents.profile.image.label" },
    { name: agent.displayName },
  );
  const chooseImage = () =>
    run(() =>
      chooseAgentMark(
        dependencies,
        projectId,
        agent,
        intl.formatMessage({ id: "agents.profile.image.title" }, { name: agent.displayName }),
      ),
    );
  const edit = (event: MouseEvent<HTMLButtonElement>) => {
    if (agent.mark === null || agent.mark === undefined) {
      chooseImage();
      return;
    }
    // A click a key made has no pointer detail.
    setMenu({ rect: event.currentTarget.getBoundingClientRect(), byKey: event.detail === 0 });
  };
  if (!props.editable) return <AgentMark agent={agent} size="lg" />;
  return (
    <>
      <button type="button" className={styles.markButton} aria-label={label} onClick={edit}>
        <AgentMark agent={agent} size="lg" />
      </button>
      {/* motion: Overlays: command palette, menus, popovers */}
      {menu === null ? null : (
        <PopoverMenu
          anchor={menu.rect}
          openedByKey={menu.byKey}
          label={label}
          items={[
            { text: intl.formatMessage({ id: "agents.profile.image.choose" }), run: chooseImage },
            {
              text: intl.formatMessage({ id: "agents.profile.image.remove" }),
              run: () => run(() => clearAgentMark(commands, projectId, agent)),
            },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
