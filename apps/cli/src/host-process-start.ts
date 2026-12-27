// How a process's start is asked of `ps` and read back. Pure: the caller runs `ps`.

/**
 * `ps` prints a start in the zone the host has now, and Node reads one in the zone it started with.
 * Both get this one, so a host that changes its zone does not move the start of a live process.
 */
const PROCESS_START_ZONE = "UTC";

/** `environment` as `ps` needs it so that {@link processStart} can read the starts it prints. */
export const processStartEnvironment = (environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...environment,
  LC_ALL: "C",
  TZ: PROCESS_START_ZONE,
});

/** A start as `ps` printed it under {@link processStartEnvironment}; null when it is not one. */
export function processStart(printed: string): number | null {
  const time = Date.parse(`${printed.trim().replace(/\s+/gu, " ")} ${PROCESS_START_ZONE}`);
  return Number.isFinite(time) ? time : null;
}
