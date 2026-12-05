/**
 * ADR-0716 pointer edges. After an agent confirms a document for the same changed target three
 * times in a row, the edge stops raising anything but removal and move reasons, until an edit to
 * the line naming the target. A confirmation is the agent's unverified statement, so a pointer
 * edge learns only from confirmations and an update of the document breaks the streak.
 */
export interface DocumentFreshnessSettlementObservation {
  documentPath: string;
  target: string;
  /** `sha256` of the text of the line naming the target when the suspicion was settled. */
  lineHash: string;
  settlement: "updated" | "confirmed" | "unresolved" | "queued" | "superseded";
  occurredAt: string;
}

export const DOCUMENT_FRESHNESS_POINTER_CONFIRMATIONS = 3;

export function documentFreshnessPointerKey(
  documentPath: string,
  target: string,
  lineHash: string,
): string {
  return `${documentPath}\u0000${target}\u0000${lineHash}`;
}

/**
 * The pointer edges an ordered settlement history proves: the last three settlements of one
 * document and target are confirmations of the same line text.
 */
export function documentFreshnessPointerEdges(
  history: readonly DocumentFreshnessSettlementObservation[],
): Set<string> {
  const byEdge = new Map<string, DocumentFreshnessSettlementObservation[]>();
  const ordered = [...history].sort((left, right) =>
    left.occurredAt < right.occurredAt ? -1 : left.occurredAt > right.occurredAt ? 1 : 0,
  );
  for (const entry of ordered) {
    const key = `${entry.documentPath}\u0000${entry.target}`;
    byEdge.set(key, [...(byEdge.get(key) ?? []), entry]);
  }
  const pointers = new Set<string>();
  for (const entries of byEdge.values()) {
    const last = entries.slice(-DOCUMENT_FRESHNESS_POINTER_CONFIRMATIONS);
    if (last.length < DOCUMENT_FRESHNESS_POINTER_CONFIRMATIONS) continue;
    const lineHash = last[0]!.lineHash;
    if (last.every((entry) => entry.settlement === "confirmed" && entry.lineHash === lineHash))
      pointers.add(documentFreshnessPointerKey(last[0]!.documentPath, last[0]!.target, lineHash));
  }
  return pointers;
}
