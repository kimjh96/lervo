import { useEffect } from "react";
import { createIntl, RawIntlProvider } from "react-intl";

import {
  bindAppUpdate,
  bindAttention,
  bindConnection,
  bindCoreReach,
  bindHostUpdate,
  bindPlannedHostRestart,
} from "../../features/connection";
import { bindProjects, useProjectStore, watchCurrentProject } from "../../features/projects";
import { bindProviders } from "../../features/providers";
import { bindAgentMarks, bindProfile, bindTeam, bindTeamChanges } from "../../features/agents";
import { bindStart, bindStartDraft, useFailedStartsReady } from "../../features/start";
import { bindWorkspaces, notificationMessages, useWorkspaceStore } from "../../features/workspaces";
import { chooseLocale, defaultLocale, messagesFor } from "../../i18n/catalog";
import { isCommandKey, NEW_WORK_KEY } from "../../platform/keyboard";
import { whileSeen } from "../../platform/visibility";
import { type Adapters, AdaptersProvider, type Notifier } from "../../ports";
import { Frame } from "../Frame";
import { useLaunched } from "./launch";

/** How often the installed bundle's version is read while the window is seen. */
const appUpdateCheckMs = 60_000;
/** How often what only a person can solve is read again while the window is seen. */
const attentionCheckMs = 5 * 60_000;

const locale = chooseLocale(navigator.languages);
const intl = createIntl({ locale, defaultLocale, messages: messagesFor(locale) });

/** Tells the commands the core advertised, now and with each workspace list. */
const watchAdvertised = (changed: (commands: readonly string[] | null) => void) => {
  changed(useWorkspaceStore.getState().advertisedCommands);
  return useWorkspaceStore.subscribe((store, previous) => {
    if (store.advertisedCommands !== previous.advertisedCommands) changed(store.advertisedCommands);
  });
};

/**
 * The application root: it binds the models to the adapters and renders the frame once the
 * launch view leaves.
 */
export function App(props: { adapters: Adapters; notifier: Notifier }) {
  const { adapters, notifier } = props;
  const launched = useLaunched(useFailedStartsReady(adapters.drafts));
  useEffect(() => {
    const {
      host,
      replacement,
      application,
      commands,
      drafts,
      lists,
      teams,
      projects,
      images,
      files,
      choosers,
    } = adapters;
    const unbind = [
      bindConnection(host),
      bindHostUpdate(replacement, host),
      bindCoreReach(host),
      bindPlannedHostRestart(application, replacement),
      // A newer bundle is installed while the window is open, so the check repeats while seen.
      bindAppUpdate(application, (check) => whileSeen(check, appUpdateCheckMs)),
      bindWorkspaces({
        client: host,
        commands,
        lists,
        notifier,
        isFocused: () => document.hasFocus(),
        text: (kind, title) => ({ title, body: intl.formatMessage(notificationMessages[kind]) }),
      }),
      bindProviders({ client: host, commands }),
      bindProjects({ commands, lists, memory: projects, images, files, choosers }),
      bindAgentMarks(
        { commands, memory: projects, images, files, choosers },
        (sha256) => useProjectStore.getState().marks[sha256] !== undefined,
      ),
      bindAttention({
        client: host,
        replacement,
        commands,
        advertised: watchAdvertised,
        project: watchCurrentProject,
        watch: (check) => whileSeen(check, attentionCheckMs),
      }),
      bindStart(),
      bindProfile(),
      bindTeam({ commands, teams, advertised: watchAdvertised, project: watchCurrentProject }),
      bindTeamChanges(commands, host),
      bindStartDraft(drafts),
    ];
    // ⌘N (Ctrl+N elsewhere) opens the start screen, as the "New work" row shows.
    const shortcut = (event: KeyboardEvent) => {
      if (!isCommandKey(event, NEW_WORK_KEY)) return;
      event.preventDefault();
      useWorkspaceStore.getState().newWork();
    };
    window.addEventListener("keydown", shortcut);
    return () => {
      window.removeEventListener("keydown", shortcut);
      for (const release of unbind) release();
    };
  }, [adapters, notifier]);
  return (
    <RawIntlProvider value={intl}>
      <AdaptersProvider value={adapters}>
        {/* motion: Launch */}
        {launched ? <Frame /> : null}
      </AdaptersProvider>
    </RawIntlProvider>
  );
}
