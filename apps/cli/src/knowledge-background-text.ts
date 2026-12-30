/** What the background knowledge commands say when a line is wrong or a run fails (ADR-1032). */
export const KNOWLEDGE_BACKGROUND_TEXT = {
  wrongLine:
    "Knowledge convergence requires status, inspect, doctor, owner, delegation, or provider-probe; status and inspect take only --json.",
  stateUnread: "Lervo could not read the state of knowledge convergence.",
  wrongDoctorLine: "Knowledge convergence doctor takes only --json.",
  hostUninspected: "Lervo could not inspect the repositories on this host.",
  wrongOwnerLine:
    "Knowledge convergence owner requires status, release, or acknowledge, and takes only --json.",
  ownerActionUnfinished: (action: string) =>
    `Lervo could not finish the ${action} of the convergence owner.`,
  wrongSeedLine: "Knowledge convergence delegation seed takes only --json.",
  wrongHostWorkerLine:
    "The host's knowledge worker requires --watch, and --provider takes claude or codex.",
  hostConfigurationUnread: "Lervo could not read the configuration that --config names.",
  probeProviderUnnamed: "Select codex or claude for the explicit native probe.",
  providerUnprobed: "Lervo could not probe the provider.",
  refreshWithoutCommand: "This resident did not start as the lervo command.",
  refreshUnstarted: (systemCode: string | undefined) =>
    `Lervo could not start the process that refreshes health: ${systemCode ?? "unknown"}.`,
  /** Node gives a process that ended either its exit code or the signal that ended it. */
  refreshProcessEnded: (exitCode: number | null, signal: string | null) =>
    `The process that refreshes health ended: ${signal ?? `exit ${exitCode ?? "unknown"}`}.`,
  refreshSlow: (slow: {
    root: string;
    code: string;
    heldMinutes: number;
    waiting: number;
    askedMinutes: number;
  }) =>
    `Repository health refreshes are slow: ${slow.code} (the one in ${slow.root} has run for ${slow.heldMinutes} min and was asked for ${slow.askedMinutes} min ago; ${slow.waiting} more wait behind it)`,
  /** `line` is the preparation cache's own, its fixed code first. */
  readingsUnstored: ({ root, line }: { root: string; line: string }) =>
    `${line} The repository is ${root}.`,
  refreshStopped: "The resident stopped before its health refresh ended.",
  projectionsWithoutResident:
    "Knowledge worker --projections serves the resident that starts it, and no resident did.",
  judgmentWithoutCommand: "This resident did not start as the lervo command.",
  judgmentUnstarted: (systemCode: string | undefined) =>
    `Lervo could not start the process that judges beside the cycles: ${systemCode ?? "unknown"}.`,
  judgmentProcessEnded: (exitCode: number | null, signal: string | null) =>
    `The process that judges beside the cycles ended: ${signal ?? `exit ${exitCode ?? "unknown"}`}.`,
  judgmentStopped: "The resident stopped before its judgment ended.",
  judgmentsWithoutResident:
    "Knowledge worker --judgments serves the resident that starts it, and no resident did.",
  wrongWorkerLine: "Knowledge worker requires --once or --watch, and --provider claude or codex.",
} as const;
