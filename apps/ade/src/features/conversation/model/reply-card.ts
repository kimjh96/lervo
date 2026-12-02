// What the reply card holds once a reply's answer comes (Mira, "Words for stops").

/**
 * The card's text after the reply `sent` was answered, or null to leave it as it is. `typed` is
 * what the card holds now; `kept` says the reply stayed in the card while it was sent. Words the
 * person typed since are never overwritten: a reply that comes back goes before them.
 */
export function cardAfterReply(
  sent: string,
  typed: string,
  kept: boolean,
  outcome: "sent" | "failed",
): string | null {
  const unchanged = typed.trim() === sent;
  if (outcome === "sent") return kept && unchanged ? "" : null;
  if (kept && unchanged) return null;
  return typed.trim().length === 0 ? sent : `${sent}\n\n${typed}`;
}
