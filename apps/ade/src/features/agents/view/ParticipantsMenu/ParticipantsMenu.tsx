import type { AgentSummary } from "@lervo/session-host-contract";
import { PopoverMenu } from "@lervo/ui";

import { toggleParticipant } from "../../model/decisions";
import { AgentMark } from "../AgentMark";

export interface ParticipantsMenuProps {
  /** The chip the menu hangs from. */
  readonly control: HTMLElement;
  readonly openedByKey: boolean;
  readonly label: string;
  /** The team's agents, and first the Product Owner that Lervo would hire, when it is offered. */
  readonly candidates: readonly Pick<AgentSummary, "agentId" | "displayName" | "roleName">[];
  readonly chosen: readonly string[];
  readonly onChange: (chosen: string[]) => void;
  readonly onClose: () => void;
}

/** The interface's own menu below the participants chip, which chooses several agents. */
export function ParticipantsMenu(props: ParticipantsMenuProps) {
  return (
    <PopoverMenu
      control={props.control}
      label={props.label}
      openedByKey={props.openedByKey}
      multiple
      items={props.candidates.map((agent) => ({
        leading: <AgentMark agent={agent} size="sm" />,
        text: agent.displayName,
        detail: agent.roleName,
        checked: props.chosen.includes(agent.agentId),
        run: () => props.onChange(toggleParticipant(props.chosen, agent.agentId)),
      }))}
      onClose={props.onClose}
    />
  );
}
