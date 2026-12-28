import type {
  ApplicationCommandName,
  ApplicationResults,
  ClientMessage,
  HostMessage,
} from "@lervo/session-host-contract";

/** The connection to the session host, as the interface shows it. */
export type ConnectionState = "connecting" | "connected" | "reconnecting" | "unavailable";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A client message that carries a request ID, without it: the session host port assigns one. */
export type Request = DistributiveOmit<Extract<ClientMessage, { requestId: string }>, "requestId">;

/** A request the session host or the core refused, with the protocol's code and parameters. */
export class RequestFailure extends Error {
  constructor(
    readonly code: string,
    readonly parameters: Readonly<Record<string, string | number | boolean>> = {},
  ) {
    super(code);
    this.name = "RequestFailure";
  }
}

/**
 * The codes of a request that got no answer: it timed out, or the session host could not be
 * reached. Only such a request can succeed when sent again unchanged; a refusal, such as
 * `range_invalid` for an item the session no longer holds or `conversation_index_corrupt`, answers
 * the same again.
 */
const UNANSWERED: ReadonlySet<string> = new Set(["request_timeout", "session_host_unavailable"]);

/** Whether a request that failed with `code` got no answer. */
export function gotNoAnswer(code: string): boolean {
  return UNANSWERED.has(code);
}

/** The codes of a core that did not answer, which may still have done what it was asked. */
const CORE_UNANSWERED: ReadonlySet<string> = new Set([
  "application_timeout",
  "application_unavailable",
]);

/** Whether the core gave no answer to a request that failed with `code`. */
export function coreGaveNoAnswer(code: string): boolean {
  return CORE_UNANSWERED.has(code);
}

/** What a failure carries when its request never left the interface. */
export const NOT_SENT = { sent: false } as const;

/**
 * Whether what a failed request asked for may be done all the same: no answer came, and nothing
 * says that it cannot have arrived, as `NOT_SENT` does, or the `reason` of a core that could not
 * start.
 */
export const mayBeDone = ({ code, parameters }: RequestFailure): boolean =>
  (gotNoAnswer(code) || coreGaveNoAnswer(code)) &&
  parameters.sent !== NOT_SENT.sent &&
  parameters.reason === undefined;

/**
 * What the models need from the session host: requests with answers, messages without one,
 * terminal input, and the streams of host messages, terminal frames, and connection states. Each
 * `on…` returns its unsubscribe function.
 */
export interface SessionHost {
  /** The connection's state now; `onState` reports each change. */
  readonly connection: ConnectionState;
  /**
   * Resolves with the request's answer, or rejects with a `RequestFailure`: the session host's
   * refusal, `request_timeout`, or `session_host_unavailable` when the connection ends first. A
   * message given as a function is built as it leaves, once this connection's session host is
   * known, for a request whose fields depend on its version.
   */
  request(message: Request | (() => Request), deadlineMs?: number): Promise<HostMessage>;
  /**
   * Sends a request whose success has no answer, such as `session.attach`. Resolves with the
   * request's ID once it left, before the session host took it: a refusal comes as a
   * `request.failed` message that names the ID. A message given as a function is built as it
   * leaves, as for `request`.
   */
  post(message: Request | (() => Request)): Promise<string>;
  /** Sends a message that is not a request, such as `session.detach`. */
  send(message: ClientMessage): Promise<void>;
  onMessage(listener: (message: HostMessage) => void): () => void;
  onState(listener: (state: ConnectionState) => void): () => void;
}

/** The session host a connection reached, as the shell reports it after each handshake. */
export interface HostIdentity {
  /** With the session host's own build as semver build metadata (`0.20.0+<build>`), when it names one. */
  readonly hostVersion: string;
  readonly appVersion: string;
  /** The build of the session host the shell bundles, or null when the shell does not say. */
  readonly hostBuild: string | null;
  /** Whether the shell can end this session host, so that the next connection starts its own. */
  readonly replaceable: boolean;
}

/**
 * The reached session host's identity, its replacement, and a new start when none could be
 * reached. The session host outlives the window, so a newer application can meet the session host
 * an older one started.
 */
export interface HostReplacement {
  /** The identity of the last connection's session host; `onIdentity` reports each new one. */
  readonly identity: HostIdentity | null;
  onIdentity(listener: (identity: HostIdentity) => void): () => void;
  /**
   * Ends the session host and its sessions; the next connection starts the shell's own. Rejects
   * with a `RequestFailure` when the shell cannot.
   */
  replace(): Promise<void>;
  /**
   * While the session host could not be started or reached, tries again now instead of after the
   * retry's wait. Does nothing while a connection is up or being made.
   */
  reconnect(): void;
}

/**
 * Lervo application commands, which the session host forwards to the resident Lervo process. The
 * session host checks each result against its command's schema, so results arrive typed.
 */
export interface ApplicationCommands {
  run<C extends ApplicationCommandName>(
    command: C,
    arguments_?: Record<string, unknown>,
  ): Promise<ApplicationResults[C]>;
}
