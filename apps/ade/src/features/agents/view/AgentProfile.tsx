import type { AgentSummary } from "@lervo/session-host-contract";
import { type KeyboardEvent, type ReactNode, useMemo, useState } from "react";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";

import { useApplicationCommands } from "../../../ports";
import { useDepartingInPlace } from "../../../ui/departing";
import { InlineAlert } from "../../../ui/InlineAlert";
import { ListRow } from "../../../ui/ListRow";
import { Presence } from "../../../ui/Presence";
import { SectionHeading } from "../../../ui/SectionHeading";
import { Select } from "../../../ui/Select";
import { useItemSpace } from "../../../ui/space";
import { useWorkspaceStore } from "../../workspaces";
import { renameAgent, setAgentModel, setAgentStatus } from "../model/controller";
import { autoModelName, effortChange, tierChangeable, tierChoices } from "../model/model-choices";
import { changeFailureCode } from "../model/roles";
import { useAgentStore } from "../model/store";
import styles from "./AgentProfile.module.css";
import { PauseSection } from "./PauseSection";
import { ProfileMark } from "./ProfileMark";
import { RoleSection } from "./RoleSection";

/** A failed change's line; Auto at another tier than the role's says what to choose first. */
const failedMessage = (failure: { code: string; auto: boolean }): MessageDescriptor =>
  failure.auto && failure.code === "agent_invalid"
    ? { id: "agents.profile.failed.autoTier" }
    : { id: "agents.profile.failed" };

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
 * The agent's name, renamed in place (ADE craft rules, 12): pressing it turns it into a field with
 * the same type; Return or leaving the field renames, and Escape keeps the name.
 */
function Name(props: { agent: AgentSummary; onRename: ((name: string) => void) | undefined }) {
  const intl = useIntl();
  const { agent, onRename } = props;
  const [editing, setEditing] = useState(false);
  if (onRename === undefined) return <h1 className={styles.name}>{agent.displayName}</h1>;
  const finish = (value: string) => {
    setEditing(false);
    const name = value.trim();
    if (name !== "" && name !== agent.displayName) onRename(name);
  };
  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") finish(event.currentTarget.value);
    if (event.key === "Escape") setEditing(false);
  };
  return editing ? (
    <input
      className={styles.name}
      data-editing=""
      aria-label={intl.formatMessage({ id: "agents.profile.rename" })}
      defaultValue={agent.displayName}
      maxLength={40}
      // The field replaces the name the person just pressed, so it takes the focus at once.
      // eslint-disable-next-line jsx-a11y/no-autofocus
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={key}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  ) : (
    <h1 className={styles.heading}>
      <button
        type="button"
        className={styles.name}
        title={intl.formatMessage({ id: "agents.profile.rename" })}
        onClick={() => setEditing(true)}
      >
        {agent.displayName}
      </button>
    </h1>
  );
}

/**
 * An agent's profile (Lervo ADE agents, "The profile"): its mark, name, and role; the model and
 * effort its sessions run with; and the conversations it takes part in. What the core cannot
 * change yet shows as text.
 */
export function AgentProfile(props: { agentId: string }) {
  const intl = useIntl();
  const commands = useApplicationCommands();
  const agent = useAgentStore((store) =>
    store.agents.find((candidate) => candidate.agentId === props.agentId),
  );
  const projectId = useAgentStore((store) => store.projectId);
  const models = useAgentStore((store) => store.models);
  const advertised = useWorkspaceStore((store) => store.advertisedCommands);
  // Derived from the store's one list, so no selector returns a new array on each read.
  const workspaces = useWorkspaceStore((store) => store.workspaces);
  const conversations = useMemo(
    () =>
      workspaces.filter(
        (workspace) =>
          workspace.projectId === projectId &&
          (workspace.participants?.includes(props.agentId) === true ||
            workspace.sessions?.some((session) => session.agentId === props.agentId) === true),
      ),
    [workspaces, projectId, props.agentId],
  );
  const select = useWorkspaceStore((store) => store.select);
  const [failure, setFailure] = useState<{ code: string; auto: boolean } | null>(null);
  if (agent === undefined || projectId === null) return null;
  /** Runs a change and shows the core's own code if it fails; `auto` when it asked for Auto. */
  const run = (change: () => Promise<void>, auto = false) => {
    setFailure(null);
    change().catch((error: unknown) => setFailure({ code: changeFailureCode(error), auto }));
  };
  const renames = advertised?.includes("agent.rename") === true;
  const pauses = advertised?.includes("agent.status") === true;
  const { model } = agent;
  const autoHolds = model !== undefined && !tierChangeable(model);
  const choosesModel =
    advertised?.includes("agent.model") === true && model !== undefined && models.length > 0;
  const choosesMark = advertised?.includes("agent.mark.set") === true;
  return (
    <div className={styles.profile}>
      <header className={styles.identity}>
        <ProfileMark agent={agent} projectId={projectId} editable={choosesMark} run={run} />
        <div className={styles.titles}>
          <Name
            agent={agent}
            onRename={
              renames
                ? (name) => run(() => renameAgent(commands, projectId, agent, name))
                : undefined
            }
          />
          <p className={styles.role}>{agent.roleName}</p>
        </div>
      </header>
      <RoleSection agent={agent} projectId={projectId} run={run} />
      {/* motion: History loads or a workspace reopens */}
      {model === undefined ? null : (
        <section className={styles.section}>
          <SectionHeading label={intl.formatMessage({ id: "agents.profile.model" })} />
          <div className={styles.model}>
            {/* motion: History loads or a workspace reopens */}
            {choosesModel ? (
              <>
                <Select
                  label={intl.formatMessage({ id: "agents.profile.model" })}
                  value={model.tier}
                  options={tierChoices(model, models)}
                  onChange={(tier) =>
                    run(() =>
                      setAgentModel(commands, projectId, agent, { tier, effort: model.effort }),
                    )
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
              </>
            ) : (
              <p className={styles.value}>{model.displayName ?? model.tier}</p>
            )}
          </div>
          <Presence contentKey={model.source}>
            {model.source === "role" ? (
              <p className={styles.note}>
                <FormattedMessage
                  id="agents.profile.model.role"
                  values={{ role: agent.roleName }}
                />
              </p>
            ) : (
              <p className={styles.note}>
                <FormattedMessage id="agents.profile.model.owner" />
              </p>
            )}
          </Presence>
          <Presence>
            {choosesModel && autoHolds ? (
              <p className={styles.note}>
                <FormattedMessage
                  id="agents.profile.model.auto"
                  values={{ model: autoModelName(model, models) }}
                />
              </p>
            ) : null}
          </Presence>
        </section>
      )}
      <section className={styles.section}>
        <SectionHeading label={intl.formatMessage({ id: "agents.profile.conversations" })} />
        <Presence contentKey={conversations.length === 0 ? "none" : "listed"}>
          {conversations.length === 0 ? (
            <p className={styles.note}>
              <FormattedMessage id="agents.profile.noConversations" />
            </p>
          ) : (
            <div className={styles.rows}>
              <ConversationRows conversations={conversations} onSelect={select} />
            </div>
          )}
        </Presence>
      </section>
      {/* motion: History loads or a workspace reopens */}
      {pauses ? (
        <PauseSection
          agent={agent}
          onChange={(pause) =>
            run(() => setAgentStatus(commands, projectId, agent, pause ? "suspended" : "active"))
          }
        />
      ) : null}
      <Presence>
        {failure === null ? null : (
          <InlineAlert size="meta">
            <FormattedMessage {...failedMessage(failure)} values={{ code: failure.code }} />
          </InlineAlert>
        )}
      </Presence>
    </div>
  );
}

type Conversation = { workspaceId: string; title?: string | null; branch: string };

const conversationKey = (workspace: Conversation) => workspace.workspaceId;

/**
 * The agent's conversations in its profile: one it joins while the profile is open arrives with
 * its space, and one it leaves or that is removed fades out where it was (ADE motion, "Coming and
 * going").
 */
function ConversationRows<T extends Conversation>(props: {
  conversations: readonly T[];
  onSelect: (workspaceId: string) => void;
}) {
  const shown = useDepartingInPlace(props.conversations, conversationKey);
  const [initial] = useState(() => new Set(props.conversations.map(conversationKey)));
  return shown.map(({ item: workspace, leaving }) => (
    <ConversationRow
      key={workspace.workspaceId}
      arrived={!initial.has(workspace.workspaceId)}
      leaving={leaving}
    >
      <ListRow
        current={false}
        onClick={() => props.onSelect(workspace.workspaceId)}
        label={workspace.title ?? workspace.branch}
      />
    </ConversationRow>
  ));
}

function ConversationRow(props: { arrived: boolean; leaving: boolean; children: ReactNode }) {
  const space = useItemSpace<HTMLDivElement>(props.arrived, props.leaving);
  return (
    <div
      ref={space}
      className={styles.conversation}
      data-arrived={props.arrived ? "true" : undefined}
      data-leaving={props.leaving ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
      inert={props.leaving}
    >
      {props.children}
    </div>
  );
}
