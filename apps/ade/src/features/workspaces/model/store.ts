import { create } from "zustand";

import type {
  Repository,
  SessionActivity,
  SessionBackground,
  SessionStatus,
  Workspace,
} from "./types";

interface WorkspaceStore {
  readonly repositories: readonly Repository[];
  readonly workspaces: readonly Workspace[];
  /** Whether the lists loaded once. */
  readonly loaded: boolean;
  /** Whether the lists shown are the ones kept from the last launch, until the core answers. */
  readonly cached: boolean;
  /** Whether a frame showed the list, kept or loaded: what changes after it moves. */
  readonly painted: boolean;
  /** Workspaces that appeared after the list was on screen, while the user watched. */
  readonly arrived: ReadonlySet<string>;
  /** The code of the last failed reload, until a reload succeeds. */
  readonly listFailure: string | null;
  /** The code of the owner's last refused rename or pin, until the next one. */
  readonly changeFailure: string | null;
  /** The conversation whose title the person edits in its sidebar row, or null. */
  readonly renaming: string | null;
  /** The conversations whose sub-conversations the person folded in the sidebar (ADR-0666). */
  readonly folded: ReadonlySet<string>;
  /** Folds or unfolds a conversation's sub-conversations. */
  toggleFolded(workspaceId: string): void;
  /**
   * The application commands the core named in its last workspace list: empty for an older core
   * that names none, and null before the first list.
   */
  readonly advertisedCommands: readonly string[] | null;
  /** Live status by session ID, from the session host's watch. */
  readonly statuses: Readonly<Record<string, SessionStatus>>;
  /** What each session's turn does, by session ID, while its latest status carries it. */
  readonly activities: Readonly<Record<string, SessionActivity>>;
  /** The work each session's provider left running, by session ID, while it runs any. */
  readonly backgrounds: Readonly<Record<string, SessionBackground>>;
  readonly selected: string | null;
  /** Counts "New work" requests, so the start screen focuses its input on each one. */
  readonly newWorkRequests: number;
  select(workspaceId: string | null): void;
  /** Opens the start screen and asks it to focus the instruction. */
  newWork(): void;
}

export const useWorkspaceStore = create<WorkspaceStore>((set) => ({
  repositories: [],
  workspaces: [],
  loaded: false,
  cached: false,
  painted: false,
  arrived: new Set(),
  listFailure: null,
  changeFailure: null,
  renaming: null,
  folded: new Set(),
  toggleFolded: (workspaceId) =>
    set((store) => {
      const folded = new Set(store.folded);
      if (!folded.delete(workspaceId)) folded.add(workspaceId);
      return { folded };
    }),
  advertisedCommands: null,
  statuses: {},
  activities: {},
  backgrounds: {},
  selected: null,
  newWorkRequests: 0,
  // Selecting what is already selected changes nothing, so nothing re-renders or moves.
  select: (selected) => set((store) => (store.selected === selected ? store : { selected })),
  newWork: () => set((store) => ({ selected: null, newWorkRequests: store.newWorkRequests + 1 })),
}));
