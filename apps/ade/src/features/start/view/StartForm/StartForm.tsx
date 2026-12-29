import { useEffect, useRef } from "react";
import { FormattedMessage, useIntl } from "react-intl";
import {
  ArrowUpIcon,
  AttachmentTray,
  IconButton,
  InputCard,
  InputField,
  Presence,
} from "@lervo/ui";

import { useApplicationCommands, useDrafts, useFiles } from "../../../../ports";
import {
  chosenParticipants,
  ParticipantsChip,
  proposesProductOwner,
  takesParticipants,
  teamAgents,
  useAgentStore,
} from "../../../agents";
import { useFileDrop, useOpenImages, viewable } from "../../../conversation";
import { useCurrentProject } from "../../../projects";
import { chooseProvider, useProviderStore } from "../../../providers";
import { useWorkspaceStore } from "../../../workspaces";
import { canStart } from "../../model/draft";
import { whenStartLoads } from "../../model/starting";
import { type StartDraft, useStartStore } from "../../model/store";
import { useFirstRun } from "../first-run";
import { useStartAttachments } from "./start-attachments";
import { StartAlert } from "../StartAlert/StartAlert";
import styles from "./StartForm.module.css";
import { ProviderChoice } from "../ProviderChoice/ProviderChoice";
import { StartNotes } from "../StartNotes/StartNotes";

export function StartForm() {
  const intl = useIntl();
  const open = useOpenImages();
  const files = useFiles();
  const commands = useApplicationCommands();
  const drafts = useDrafts();
  const repositories = useWorkspaceStore((store) => store.repositories);
  const newWork = useWorkspaceStore((store) => store.newWorkRequests);
  const input = useRef<HTMLTextAreaElement>(null);
  const registry = useProviderStore((store) => store.registry);
  const draft = useStartStore((store) => store.draft);
  const setDraft = (next: StartDraft) => useStartStore.setState({ draft: next, error: null });
  // New work goes into the project the switcher shows.
  const project = useCurrentProject();
  const repository = project?.projectId ?? "";
  const provider = chooseProvider(registry, draft.provider);
  // The registry holds only providers with the native conversation; one needs no choice.
  const offered = registry.status === "loaded" ? registry.providers : [];
  const error = useStartStore((store) => store.error);
  const { attachments, joinTakesImages } = useStartAttachments();
  // With no project yet, the card adds the first one.
  const firstRun = useFirstRun();
  const dragging = useFileDrop(attachments.drop);
  const ready = canStart({ ...draft, repository }, attachments.holds) && !attachments.preparing;
  // The conversation starts with the project's team agents the person chose, or its default;
  // only a core that takes participants is sent them (Lervo ADE agents, "Participants").
  const team = teamAgents(useAgentStore((store) => store.agents));
  const shownProject = useAgentStore((store) => store.projectId);
  const takes = useWorkspaceStore((store) => takesParticipants(store.advertisedCommands));
  // The chip shows once the project's agents are loaded, so it never flashes a proposal before
  // the team appears. A team without a Product Owner is offered one that Lervo hires (ADR-0646).
  const agentsKnown = useAgentStore((store) => store.loaded);
  const offers = takes && shownProject === repository && agentsKnown;
  const offeredTeam = offers ? team : [];
  const proposesOwner = offers && proposesProductOwner(team);
  const participants = offers ? chosenParticipants(draft.participants, offeredTeam) : [];
  const tray = attachments.tray(intl);

  // The input takes focus when the screen opens and on each "New work".
  useEffect(() => input.current?.focus(), [newWork]);

  const submit = () => {
    if (!ready) return;
    // The manifest name, which the workspace list reports for the workspace that results.
    const name = project?.name ?? "";
    whenStartLoads((startWork) => {
      const chosen = {
        // As it is now: the person may have typed on while the part loaded.
        ...useStartStore.getState().draft,
        repository,
        provider: provider?.provider ?? "",
        participants,
      };
      const taken = attachments.take();
      void startWork(
        { commands, drafts },
        chosen,
        name,
        taken.images,
        taken.files,
        joinTakesImages,
        taken.lent,
      );
    });
  };

  return (
    <div className={styles.start}>
      {/* Paste reaches the card from its field, where the person pastes. */}
      <div className={styles.column} onPaste={attachments.paste}>
        <h1 className={styles.question}>
          <FormattedMessage id="start.question" />
        </h1>
        <InputCard
          surface="input"
          layout="stacked"
          onSubmit={submit}
          dropHint={dragging ? intl.formatMessage({ id: "conversation.files.drop" }) : undefined}
          attachments={
            /* motion: Coming and going */
            tray.images.length === 0 && tray.files.length === 0 ? undefined : (
              <AttachmentTray
                images={tray.images}
                files={tray.files}
                onRemove={attachments.remove}
                onOpenImage={(index) => open(...viewable(tray.images, index))}
                onOpenFile={(key) => {
                  const path = attachments.pathOf(key);
                  if (path !== undefined) files.reveal(path);
                }}
              />
            )
          }
        >
          <InputField
            ref={input}
            size="input"
            rows={3}
            label={intl.formatMessage({ id: "start.instruction.label" })}
            placeholder={intl.formatMessage({ id: "start.instruction.placeholder" })}
            value={draft.instruction}
            onChange={(instruction) => setDraft({ ...draft, instruction })}
            onSubmit={submit}
          />
          <div className={styles.bar}>
            <Presence as="span">
              {!offers ? null : (
                <ParticipantsChip
                  team={offeredTeam}
                  chosen={participants}
                  proposesProductOwner={proposesOwner}
                  onChange={(next) => setDraft({ ...draft, participants: next })}
                />
              )}
            </Presence>
            <ProviderChoice
              offered={offered}
              chosen={offered.length < 2 ? null : (provider?.provider ?? null)}
              onChange={(value) => setDraft({ ...draft, provider: value })}
            />
            <IconButton
              round
              type="submit"
              className={styles.submit}
              disabled={!ready}
              label={intl.formatMessage({ id: "start.submit" })}
              icon={<ArrowUpIcon size="lg" />}
            />
          </div>
        </InputCard>
        <StartNotes
          noRepository={repositories.length === 0 && !firstRun.managed}
          olderProvider={registry.status === "older"}
        />
        <StartAlert error={error} notice={attachments.notice(intl)} className={styles.error} />
      </div>
    </div>
  );
}
