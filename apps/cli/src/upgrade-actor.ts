/**
 * Who runs `lervo upgrade` (ADR-0708). `foreground` is an owner or agent who runs the command and
 * commits what it leaves in the working tree. `host_follower` is the host follower's pass after a
 * release: it writes no repository byte, and each stage that would change one waits as
 * `needs_foreground_upgrade`, which the follower reports as pending.
 */
export type UpgradeActor = "foreground" | "host_follower";

/**
 * The environment variable the host follower sets on each `lervo upgrade` it runs. An environment
 * value, not an option, so a follower of either release can run an upgrade of the other: an
 * unknown option would fail the upgrade's strict argument parse.
 */
export const UPGRADE_ACTOR_VARIABLE = "LERVO_UPGRADE_ACTOR";

/**
 * The launchd label of the host follower service. launchd puts a job's label in its environment as
 * `XPC_SERVICE_NAME`, and a follower of an earlier release passes its whole environment to each
 * upgrade it runs without setting `LERVO_UPGRADE_ACTOR`. So the first pass after the release that
 * brings this rule, which that earlier follower runs, is a follower pass too.
 */
const HOST_FOLLOWER_LAUNCHD_LABEL = "com.lervo.host.follow";

/** The actor the environment names; anything but the follower's marks is a foreground run. */
export function upgradeActorFrom(environment: NodeJS.ProcessEnv): UpgradeActor {
  return environment[UPGRADE_ACTOR_VARIABLE] === "host_follower" ||
    environment.XPC_SERVICE_NAME === HOST_FOLLOWER_LAUNCHD_LABEL
    ? "host_follower"
    : "foreground";
}

/**
 * The reason a stage that changes repository bytes waits when the host follower runs the upgrade.
 * The follower writes no repository byte; a foreground `lervo upgrade --apply` by an owner or
 * agent writes it into the working tree for them to commit.
 */
export const NEEDS_FOREGROUND_UPGRADE = "needs_foreground_upgrade";
