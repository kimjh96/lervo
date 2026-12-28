import type { AgentSummary } from "@lervo/session-host-contract";
import { type ReactNode, useMemo, useState } from "react";
import { FormattedMessage, type MessageDescriptor, useIntl } from "react-intl";
import {
  EditableName,
  InlineAlert,
  ListRow,
  Presence,
  Text,
  useArrivals,
  useDepartingInPlace,
  useItemSpace,
} from "@lervo/ui";

import { failureCode, useApplicationCommands } from "../../../../ports";
import { useWorkspaceStore } from "../../../workspaces";
import { renameAgent, setAgentStatus } from "../../model/controller";
import { tierChangeable } from "../../model/model-choices";
import { useAgentStore } from "../../model/store";
import styles from "./AgentProfile.module.css";
import { ModelSection } from "../ModelSection/ModelSection";
import { PauseSection } from "../PauseSection/PauseSection";
import { ProfileNote } from "../ProfileNote/ProfileNote";
import { ProfileSection } from "../ProfileSection/ProfileSection";
import { ProfileMark } from "../ProfileMark/ProfileMark";
import { RoleSection } from "../RoleSection/RoleSection";

/** A failed change's line; Auto at another tier than the role's says what to choose first. */
const failedMessage = (failure: { code: string; auto: boolean }): MessageDescriptor =>
  failure.auto && failure.code === "agent_invalid"
    ? { id: "agents.profile.failed.autoTier" }
    : { id: "agents.profile.failed" };

/**
 * The agent's name, renamed in place (ADE craft rules, 12), as a conversation's title is: pressing
 * it turns it into a field with the same type; Return or leaving the field renames, and Escape
 * keeps the name.
 */
function Name(props: { agent: AgentSummary; onRename: ((name: string) => void) | undefined }) {
  const intl = useIntl();
  const { agent, onRename } = props;
  return (
    <Text
      as="h1"
      type="title"
      tone="primary"
      className={onRename === undefined ? `${styles.heading} ${styles.still}` : styles.heading}
    >
      {onRename === undefined ? (
        agent.displayName
      ) : (
        <EditableName
          name={agent.displayName}
          label={intl.formatMessage({ id: "agents.profile.rename" })}
          action={intl.formatMessage({ id: "agents.profile.rename" })}
          maxLength={40}
          onRename={onRename}
        />
      )}
    </Text>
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
    change().catch((error: unknown) => setFailure({ code: failureCode(error), auto }));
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
          <Text as="p" type="note" tone="secondary">
            {agent.roleName}
          </Text>
        </div>
      </header>
      {/* What the profile knows when it first paints shows at once; a section that arrives with
          later data, such as the commands a core advertises, opens its space and fades in (ADE
          motion, rules 4 and 5; mockup 4-3). */}
      <Presence enterOnMount={false}>
        {advertised?.includes("agent.role") === true ? (
          <RoleSection agent={agent} projectId={projectId} run={run} />
        ) : null}
      </Presence>
      <Presence enterOnMount={false}>
        {model === undefined ? null : (
          <ModelSection
            agent={agent}
            model={model}
            projectId={projectId}
            choosesModel={choosesModel}
            autoHolds={autoHolds}
            run={run}
          />
        )}
      </Presence>
      <ProfileSection label={intl.formatMessage({ id: "agents.profile.conversations" })}>
        <Presence contentKey={conversations.length === 0 ? "none" : "listed"}>
          {conversations.length === 0 ? (
            <ProfileNote>
              <FormattedMessage id="agents.profile.noConversations" />
            </ProfileNote>
          ) : (
            <div className={styles.rows}>
              <ConversationRows conversations={conversations} onSelect={select} />
            </div>
          )}
        </Presence>
      </ProfileSection>
      <Presence enterOnMount={false}>
        {pauses ? (
          <PauseSection
            agent={agent}
            onChange={(pause) =>
              run(() => setAgentStatus(commands, projectId, agent, pause ? "suspended" : "active"))
            }
          />
        ) : null}
      </Presence>
      <Presence dwell={false}>
        {failure === null ? null : (
          <InlineAlert size="meta" className={styles.failure}>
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
  const arrives = useArrivals(props.conversations, conversationKey);
  return shown.map(({ item: workspace, leaving }) => (
    <ConversationRow
      key={workspace.workspaceId}
      arrived={arrives(workspace.workspaceId)}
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
      aria-hidden={props.leaving ? true : undefined}
      inert={props.leaving}
    >
      {props.children}
    </div>
  );
}
