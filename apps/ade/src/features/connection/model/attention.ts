import type { AttentionReadResult } from "@lervo/session-host-contract";

import {
  type ApplicationCommands,
  failureCode,
  type HostReplacement,
  type SessionHost,
} from "../../../ports";
import { useConnectionStore } from "./store";
import { hostKnows } from "./update";

/** Calls its listener with the value now and on each change; returns the stop function. */
type Watch<Value> = (changed: (value: Value) => void) => () => void;

/** What reading a project's attention needs, from the composition root. */
export interface AttentionInput {
  readonly client: Pick<SessionHost, "connection" | "onState">;
  readonly replacement: Pick<HostReplacement, "identity">;
  readonly commands: ApplicationCommands;
  /** The commands the core advertised in its last workspace list; null before the first. */
  readonly advertised: Watch<readonly string[] | null>;
  /** The current project; null while there is none. */
  readonly project: Watch<string | null>;
  /** When to look again while the window is seen. */
  readonly watch: (check: () => void) => () => void;
}

/**
 * Keeps what only a person can solve for the current project (operating attention, "In the
 * application"): it is read after the lists load, never before them, then when the project
 * changes, on each connection, and on each `watch` signal, so a solved problem leaves by itself.
 * Another project's problems never stay, and a read that failed is kept as unread, never as none.
 * An older core or session host never receives the command. Returns the unbind function.
 */
export function bindAttention(input: AttentionInput): () => void {
  let advertised: readonly string[] | null = null;
  let project: string | null = null;
  // Whether this connection's first read is still due, and which read is the newest one.
  let due = true;
  let newest = 0;
  const show = (attention: AttentionReadResult | null) =>
    useConnectionStore.setState({ attention });
  const read = () => {
    if (project === null || input.client.connection !== "connected") return;
    if (advertised === null) return;
    due = false;
    if (
      !advertised.includes("attention.read") ||
      !hostKnows(input.replacement.identity, "attentionRead")
    )
      return show(null);
    const mine = ++newest;
    input.commands.run("attention.read", { projectId: project }).then(
      (attention) => {
        if (mine === newest) show(attention);
      },
      (failure: unknown) => {
        // The connection's own line says that it ended; what was read before stays until the next.
        if (mine === newest && input.client.connection === "connected")
          show({ items: [], unread: [failureCode(failure)] });
      },
    );
  };
  const unbind = [
    input.project((next) => {
      if (next === project) return;
      project = next;
      newest += 1;
      show(null);
      read();
    }),
    input.advertised((next) => {
      advertised = next;
      if (due) read();
    }),
    input.client.onState((state) => {
      if (state === "connected") return;
      due = true;
      // The next connection's core says its commands again.
      advertised = null;
    }),
    input.watch(read),
  ];
  return () => {
    newest += 1;
    for (const each of unbind) each();
  };
}
