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
  wrongWorkerLine: "Knowledge worker requires --once or --watch, and --provider claude or codex.",
} as const;
