import type { Request, SessionHost } from "../../../ports";

/** An attach the shell took, and what the session host made of it. */
export interface SentAttach {
  /**
   * Whether the session host refused the attach, as it does while it does not run the session. It
   * takes one connection's requests in order, so this is known once a request sent after the
   * attach is answered, and not when such a request timed out.
   */
  refused(): boolean;
  /** Stops listening for the refusal. */
  letGo(): void;
}

/**
 * Attaches to a session. An attach that holds has no answer, and one that does not is refused with
 * a message of its own, which can arrive before the send resolves: so the refusals are heard from
 * before the attach leaves. `onRefused` runs when one is heard after the send resolved.
 */
export async function sendAttach(
  client: SessionHost,
  message: Request | (() => Request),
  onRefused: () => void = () => undefined,
): Promise<SentAttach> {
  const failed = new Set<string>();
  let sent: string | undefined;
  const letGo = client.onMessage((heard) => {
    if (heard.kind !== "request.failed") return;
    failed.add(heard.requestId);
    if (heard.requestId === sent) onRefused();
  });
  try {
    const requestId = await client.post(message);
    sent = requestId;
    return { refused: () => failed.has(requestId), letGo };
  } catch (failure) {
    letGo();
    throw failure;
  }
}
