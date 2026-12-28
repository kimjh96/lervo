import { codeSchema, type HostMessage } from "@lervo/session-host-contract";

import type { ApplicationCommands, SessionHost } from "../../../ports";
import { useConnectionStore } from "./store";

/** The code a resident core that could not be reached is shown with when no reason is known. */
const CORE_FAILED_CODE = "core_unavailable";
const CODE = new RegExp(codeSchema.pattern, "u");

/**
 * What the session host's `notice` says about reaching its core, or `undefined` for any other:
 * null while reached, or the code that tells why not. A session host that names no reason, or
 * one that is not a code, is shown with `core_unavailable`.
 */
export function coreFailureIn(message: HostMessage): string | null | undefined {
  if (message.kind !== "notice" || message.code !== "core_unreachable") return undefined;
  if (message.parameters["unreachable"] !== true) return null;
  const reason = message.parameters["reason"];
  return typeof reason === "string" && CODE.test(reason) ? reason : CORE_FAILED_CODE;
}

/**
 * Shows that the session host could not reach its core, until it does. The state belongs to one
 * connection: the next one's session host says it again. Returns the unsubscribe function.
 */
export function bindCoreReach(host: Pick<SessionHost, "onMessage" | "onState">): () => void {
  const unbind = [
    host.onMessage((message) => {
      const coreFailure = coreFailureIn(message);
      if (coreFailure !== undefined) useConnectionStore.setState({ coreFailure });
    }),
    host.onState((state) => {
      if (state !== "connected") useConnectionStore.setState({ coreFailure: null });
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
