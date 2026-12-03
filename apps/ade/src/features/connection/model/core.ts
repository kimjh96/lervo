import type { HostMessage } from "@lervo/session-host-contract";

import type { ApplicationCommands, SessionHost } from "../../../ports";
import { useConnectionStore } from "./store";

/** What the session host's `notice` says about reaching its core, or `undefined` for any other. */
export function coreUnreachableIn(message: HostMessage): boolean | undefined {
  if (message.kind !== "notice" || message.code !== "core_unreachable") return undefined;
  return message.parameters["unreachable"] === true;
}

/**
 * Shows that the session host could not reach its core, until it does. The state belongs to one
 * connection: the next one's session host says it again. Returns the unsubscribe function.
 */
export function bindCoreReach(host: Pick<SessionHost, "onMessage" | "onState">): () => void {
  const unbind = [
    host.onMessage((message) => {
      const coreUnreachable = coreUnreachableIn(message);
      if (coreUnreachable !== undefined) useConnectionStore.setState({ coreUnreachable });
    }),
    host.onState((state) => {
      if (state !== "connected") useConnectionStore.setState({ coreUnreachable: false });
    }),
  ];
  return () => {
    for (const each of unbind) each();
  };
}

/** Tries the core again. A list is what any core answers, and asking for one starts it. */
export function retryCore(commands: Pick<ApplicationCommands, "run">): void {
  void commands.run("workspace.list", {}).catch(() => undefined);
}
