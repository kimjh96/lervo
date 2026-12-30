import type { HostMessage } from "@lervo/session-host-contract";

import {
  failureCode,
  type HostIdentity,
  type HostReplacement,
  type SessionHost,
} from "../../../ports";
import { type HostUpdate, useConnectionStore } from "./store";

/** Whether `version` is older than `than` by `major.minor.patch`; an unreadable one is not. */
export function olderVersion(version: string, than: string): boolean {
  const parse = (value: string) => /^(\d+)\.(\d+)\.(\d+)/u.exec(value)?.slice(1, 4).map(Number);
  const [left, right] = [parse(version), parse(than)];
  if (left === undefined || right === undefined) return false;
  const differs = left.findIndex((part, index) => part !== right[index]);
  return differs !== -1 && (left[differs] ?? 0) < (right[differs] ?? 0);
}

/**
 * The first session host release that knows each request or field the interface sends only to a
 * session host that knows it. The application restarts into a newer release on its own while the
 * session host keeps its sessions running, so a feature asks for the release that brought its
 * request, not for a session host as new as the application.
 */
const HOST_RELEASES = {
  interrupt: "0.5.0",
  images: "0.7.0",
  answers: "0.10.0",
  messages: "0.19.0",
  /** `work.read` joined the core link's results in this release. */
  workRead: "0.21.0",
  /** `session.attach` takes `follows`, so a room's lane lets a resting agent's provider stop. */
  follows: "0.22.0",
  /** `attention.read` joined the core link's results in this release. */
  attentionRead: "0.27.13",
  /** `conversation.range` takes `withSequence`, so a page names the newest change it holds. */
  pageSequence: "0.27.14",
  /** `conversation.range` takes `synced`, so a stored page holds all its transcript held. */
  syncedPages: "0.27.35",
  /** `room.join` takes `images`, which an older session host drops without a word. */
  joinImages: "0.27.28",
} as const;

/** A request or field that only some session host releases know. */
export type HostFeature = keyof typeof HOST_RELEASES;

/**
 * Whether the reached session host knows `feature`'s request. An older one ends the connection on
 * a request it cannot validate, so the feature waits for a restart.
 */
export function hostKnows(identity: HostIdentity | null, feature: HostFeature): boolean {
  return identity !== null && !olderVersion(identity.hostVersion, HOST_RELEASES[feature]);
}

/** The session host's own build, from its version's build metadata; null when it names none. */
function buildOf(hostVersion: string): string | null {
  return /\+([a-f0-9]{16})$/u.exec(hostVersion)?.[1] ?? null;
}

/**
 * Whether the application should offer to replace the reached session host. The ADE's one version
 * changes with every release, also one that leaves the session host as it was, so when both builds
 * are known they decide: another build is offered, unless the session host is newer than the
 * application, which an older application leaves alone. A session host or shell that names no
 * build is compared by version, as before.
 */
export function hostChanged(identity: HostIdentity): boolean {
  const running = buildOf(identity.hostVersion);
  if (running !== null && identity.hostBuild !== null)
    return (
      running !== identity.hostBuild && !olderVersion(identity.appVersion, identity.hostVersion)
    );
  return olderVersion(identity.hostVersion, identity.appVersion);
}

/**
 * The update a session host with `identity` offers, when its resident core is `coreOutdated` or
 * not. A session host of another build is named first: restarting it also starts a current core.
 */
export function updateFor(identity: HostIdentity, coreOutdated = false): HostUpdate {
  if (!identity.replaceable) return { kind: "none" };
  if (hostChanged(identity)) return { kind: "available", reason: "host" };
  return coreOutdated ? { kind: "available", reason: "core" } : { kind: "none" };
}

/**
 * The update after a connection reaches a session host with `identity`, or after it says whether
 * its core is outdated. While a restart runs, an older session host still shutting down keeps the
 * restart going, and the first session host with nothing newer to offer ends it as `restarted`,
 * because nothing else on screen shows the result. A session host that replaced itself with an
 * installed one between connections, so that the `previous` connection's reached another version,
 * is stated as `restarted` too once it has nothing newer to offer: it did so on its own, and only
 * this line says so afterwards.
 */
export function nextUpdate(
  current: HostUpdate,
  identity: HostIdentity,
  coreOutdated = false,
  previous: HostIdentity | null = null,
): HostUpdate {
  const next = updateFor(identity, coreOutdated);
  if (current.kind === "restarting")
    return next.kind === "available" ? current : { kind: "restarted" };
  const replaced = previous !== null && previous.hostVersion !== identity.hostVersion;
  return replaced && next.kind === "none" ? { kind: "restarted" } : next;
}

/**
 * Whether the session host's `notice` says that its resident core runs an executable other than
 * the installed `lervo`, or `undefined` for any other message.
 */
export function coreOutdatedIn(message: HostMessage): boolean | undefined {
  if (message.kind !== "notice" || message.code !== "core_outdated") return undefined;
  return message.parameters["outdated"] === true;
}

/**
 * Offers to replace a session host of another build than the application's, or one whose resident
 * core runs an outdated CLI, on each connection. The interface replaces nothing on its own: it
 * cannot tell when it has heard every running session's status. The session host can, so once an
 * install leaves another session host beside it, that one takes its place; the next connection then
 * reaches another version, which this states afterwards.
 * The core's state belongs to one connection, so it is forgotten when the connection ends; the
 * next one's session host says it again. Returns the unsubscribe function.
 */
export function bindHostUpdate(
  replacement: HostReplacement,
  host: Pick<SessionHost, "onMessage" | "onState">,
): () => void {
  let coreOutdated = false;
  // The identity the last update came from, so a session host that replaced itself is told apart.
  let previous: HostIdentity | null = null;
  const apply = () => {
    const identity = replacement.identity;
    if (identity === null) return;
    const before = previous;
    previous = identity;
    useConnectionStore.setState((store) => ({
      update: nextUpdate(store.update, identity, coreOutdated, before),
    }));
  };
  apply();
  const unbind = [
    replacement.onIdentity(apply),
    host.onMessage((message) => {
      const outdated = coreOutdatedIn(message);
      if (outdated === undefined || outdated === coreOutdated) return;
      coreOutdated = outdated;
      // A session host shutting down for a restart may still report its core; only the next
      // connection's identity ends the restart.
      if (useConnectionStore.getState().update.kind !== "restarting") apply();
    }),
    host.onState((state) => {
      if (state !== "connected") coreOutdated = false;
    }),
  ];
  return () => {
    for (const each of unbind) each();
  };
}

/**
 * Ends the older session host. The connection then ends, and the next one starts the shell's own
 * session host, whose identity clears the offer.
 */
export async function restartHost(replacement: HostReplacement): Promise<void> {
  useConnectionStore.setState({ update: { kind: "restarting" } });
  try {
    await replacement.replace();
  } catch (failure) {
    useConnectionStore.setState({ update: { kind: "failed", code: failureCode(failure) } });
  }
}

/** Clears the line that stated the restart, once it has stayed `motion.duration.settle`. */
export function settleHostUpdate(): void {
  if (useConnectionStore.getState().update.kind === "restarted")
    useConnectionStore.setState({ update: { kind: "none" } });
}
