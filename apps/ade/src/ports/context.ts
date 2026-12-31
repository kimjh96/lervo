import { createContext, useContext } from "react";

import type { Application } from "./application";
import type { Choosers } from "./choosers";
import type { Clipboard } from "./clipboard";
import type { Drafts } from "./drafts";
import type { Files } from "./files";
import type { Images } from "./images";
import type { LateLineLog } from "./late-lines";
import type { ListCache } from "./lists";
import type { Menus } from "./menus";
import type { PageScrollLog } from "./page-scrolls";
import type { ProjectMemory } from "./project-memory";
import type { ApplicationCommands, HostReplacement, SessionHost } from "./session-host";
import type { TeamCache } from "./teams";
import type { ViewMoveLog } from "./view-moves";

/** The adapters the composition root gives the views. */
export interface Adapters {
  readonly host: SessionHost;
  readonly replacement: HostReplacement;
  readonly application: Application;
  readonly commands: ApplicationCommands;
  readonly drafts: Drafts;
  readonly lists: ListCache;
  readonly teams: TeamCache;
  readonly clipboard: Clipboard;
  readonly images: Images;
  readonly files: Files;
  readonly choosers: Choosers;
  readonly menus: Menus;
  readonly projects: ProjectMemory;
  readonly viewMoves: ViewMoveLog;
  readonly pageScrolls: PageScrollLog;
  readonly lateLines: LateLineLog;
}

const AdaptersContext = createContext<Adapters | null>(null);

/** Gives the views their adapters; only the composition root renders it. */
export const AdaptersProvider = AdaptersContext.Provider;

function useAdapters(): Adapters {
  const adapters = useContext(AdaptersContext);
  if (adapters === null) throw new Error("This component needs an AdaptersProvider.");
  return adapters;
}

/** The interface's one session-host connection. Views receive it, never create one. */
export function useSessionHost(): SessionHost {
  return useAdapters().host;
}

/** The reached session host's identity, and its replacement by the shell's own. */
export function useHostReplacement(): HostReplacement {
  return useAdapters().replacement;
}

/** The installed application, which a newer bundle can replace while this one runs. */
export function useApplication(): Application {
  return useAdapters().application;
}

/** Application commands through the session host and the Lervo core. */
export function useApplicationCommands(): ApplicationCommands {
  return useAdapters().commands;
}

/** The system clipboard. */
export function useClipboard(): Clipboard {
  return useAdapters().clipboard;
}

/** Prepares pasted images for a message. */
export function useImages(): Images {
  return useAdapters().images;
}

/** Files attached to a message by path. */
export function useFiles(): Files {
  return useAdapters().files;
}

/** The system's open panel. */
export function useChoosers(): Choosers {
  return useAdapters().choosers;
}

/** The system's context menu. */
export function useMenus(): Menus {
  return useAdapters().menus;
}

/** The selected project and kept marks between launches. */
export function useProjectMemory(): ProjectMemory {
  return useAdapters().projects;
}

/** Where unsent text survives reloads. */
export function useDrafts(): Drafts {
  return useAdapters().drafts;
}

/** The lists kept from the last launch, which the workspace models refresh. */
export function useListCache(): ListCache {
  return useAdapters().lists;
}

/** Where the conversation view's moves that no reader made are kept. */
export function useViewMoveLog(): ViewMoveLog {
  return useAdapters().viewMoves;
}

/** Where what the page did during each scroll of the conversation is kept. */
export function usePageScrollLog(): PageScrollLog {
  return useAdapters().pageScrolls;
}

/** Where the lines that came late into a conversation are kept. */
export function useLateLineLog(): LateLineLog {
  return useAdapters().lateLines;
}
