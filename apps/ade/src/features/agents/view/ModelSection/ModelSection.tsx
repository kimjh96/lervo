import type { AgentSummary } from "@lervo/session-host-contract";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import { Presence, Select, Text } from "@lervo/ui";

import { useApplicationCommands } from "../../../../ports";
import { setAgentModel } from "../../model/controller";
import { autoModelName, effortChange, tierChoices } from "../../model/model-choices";
import { useAgentStore } from "../../model/store";
import { ProfileChoices } from "../ProfileChoices/ProfileChoices";
import { ProfileNote } from "../ProfileNote/ProfileNote";
import { ProfileSection } from "../ProfileSection/ProfileSection";

/** Each effort's words: the provider's own choice first, then lowest first. */
const EFFORTS: readonly { value: string; message: MessageDescriptor }[] = [
  { value: "auto", message: { id: "agents.profile.effort.auto" } },
  { value: "low", message: { id: "agents.profile.effort.low" } },
  { value: "medium", message: { id: "agents.profile.effort.medium" } },
  { value: "high", message: { id: "agents.profile.effort.high" } },
  { value: "xhigh", message: { id: "agents.profile.effort.xhigh" } },
  { value: "max", message: { id: "agents.profile.effort.max" } },
];

/**
 * The model and effort an agent's sessions run with, in its profile (Lervo ADE agents, "The
 * profile"): two menus when the core can change them, or the model's name, and where the choice
 * comes from. The menus replace the name in place when the choices arrive later (ADE motion,
 * "Changing in place").
 */
export function ModelSection(props: {
  agent: AgentSummary;
  model: NonNullable<AgentSummary["model"]>;
  projectId: string;
  choosesModel: boolean;
  autoHolds: boolean;
  run: (change: () => Promise<void>, auto?: boolean) => void;
}) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const models = useAgentStore((store) => store.models);
  const { agent, model, projectId, choosesModel, autoHolds, run } = props;
  return (
    <ProfileSection label={intl.formatMessage({ id: "agents.profile.model" })}>
      <Presence enterOnMount={false} contentKey={choosesModel ? "menus" : "name"}>
        {choosesModel ? (
          <ProfileChoices>
            <Select
              label={intl.formatMessage({ id: "agents.profile.model" })}
              value={model.tier}
              options={tierChoices(model, models)}
              onChange={(tier) =>
                run(() => setAgentModel(commands, projectId, agent, { tier, effort: model.effort }))
              }
            />
            <Select
              label={intl.formatMessage({ id: "agents.profile.effort" })}
              value={model.effort}
              options={EFFORTS.map((effort) => ({
                value: effort.value,
                text: intl.formatMessage(effort.message),
              }))}
              onChange={(effort) =>
                run(
                  () => setAgentModel(commands, projectId, agent, effortChange(model, effort)),
                  effort === "auto",
                )
              }
            />
          </ProfileChoices>
        ) : (
          <Text as="p" type="body" tone="primary">
            {model.displayName ?? model.tier}
          </Text>
        )}
      </Presence>
      <Presence dwell={false} contentKey={model.source}>
        {model.source === "role" ? (
          <ProfileNote>
            <FormattedMessage id="agents.profile.model.role" values={{ role: agent.roleName }} />
          </ProfileNote>
        ) : (
          <ProfileNote>
            <FormattedMessage id="agents.profile.model.owner" />
          </ProfileNote>
        )}
      </Presence>
      <Presence dwell={false}>
        {choosesModel && autoHolds ? (
          <ProfileNote>
            <FormattedMessage
              id="agents.profile.model.auto"
              values={{ model: autoModelName(model, models) }}
            />
          </ProfileNote>
        ) : null}
      </Presence>
    </ProfileSection>
  );
}
