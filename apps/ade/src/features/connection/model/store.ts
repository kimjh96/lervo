import { create } from "zustand";

import type { AttentionReadResult } from "@lervo/session-host-contract";

import type { ConnectionState, SessionHost } from "../../../ports";

/**
 * Why restarting the session host would bring something newer: the session host is older than
 * the application (`host`), or its resident core still runs the `lervo` that was installed before
 * a CLI upgrade (`core`).
 */
export type HostUpdateReason = "host" | "core";

/**
 * Whether the session host can be replaced for something newer, and the replacement's progress.
 * Only a newer application offers it for the session host's age; an older one leaves a newer
 * session host alone.
 */
export type HostUpdate =
  | { readonly kind: "none" }
  | { readonly kind: "available"; readonly reason: HostUpdateReason }
  | { readonly kind: "restarting" }
  /** The new session host answered; the screen shows no other sign of it. */
  | { readonly kind: "restarted" }
  | { readonly kind: "failed"; readonly code: string };

/**
 * Whether the installed bundle names a newer version than the running application, and the
 * restart into it. `version` is the installed one.
 */
export type AppUpdate =
  | { readonly kind: "none" }
  | { readonly kind: "available"; readonly version: string }
  | { readonly kind: "restarting" }
  | { readonly kind: "failed"; readonly version: string; readonly code: string };

interface ConnectionStore {
  readonly state: ConnectionState;
  readonly update: HostUpdate;
  readonly appUpdate: AppUpdate;
  /**
   * The code that tells why the session host could not reach its core when it tried, or null
   * while it could.
   */
  readonly coreFailure: string | null;
  /**
   * What only a person can solve for the current project, and what could not be checked; null
   * until it is read, and from a core that does not read it.
   */
  readonly attention: AttentionReadResult | null;
}

/**
 * The connection's state, which only the session-host client changes, the updates of the session
 * host and the application, and what needs a person before Lervo can go on.
 */
export const useConnectionStore = create<ConnectionStore>(() => ({
  state: "connecting",
  update: { kind: "none" },
  appUpdate: { kind: "none" },
  coreFailure: null,
  attention: null,
}));

/** Mirrors `client`'s connection state into the store; returns the unsubscribe function. */
export function bindConnection(client: Pick<SessionHost, "connection" | "onState">): () => void {
  useConnectionStore.setState({ state: client.connection });
  return client.onState((state) => useConnectionStore.setState({ state }));
}
