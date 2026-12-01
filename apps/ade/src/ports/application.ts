/** The running application's version and the one its installed bundle names. */
export interface ApplicationVersions {
  readonly running: string;
  /** Null outside a bundle, such as a development build, or when the bundle names no version. */
  readonly installed: string | null;
}

/**
 * The installed application. Installing a newer bundle replaces the files under the running
 * window, which keeps running the old code until it restarts from the bundle on disk.
 */
export interface Application {
  versions(): Promise<ApplicationVersions>;
  /**
   * Relaunches from the bundle on disk; with `restartHost`, the new window restarts the session
   * host next. The process exits, so the promise settles, either way, only when the window kept
   * running.
   */
  restart(options: { readonly restartHost: boolean }): Promise<unknown>;
  /**
   * Whether the window before this one relaunched it to restart the session host. The shell keeps
   * the plan in the process, so reading it again finds it until it is cleared.
   */
  plannedHostRestart(): Promise<boolean>;
  /** Ends the plan once it is handled, so a reloaded page restarts nothing. */
  clearPlannedHostRestart(): Promise<void>;
}
