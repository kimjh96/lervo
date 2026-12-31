// What an assessment of an owner turn costs the rule-capture budget.

/**
 * The tokens of one assessment that count against the rule-capture budget. ADR-0563 S2: plan
 * context and plan items are not owner-rule assessment work, so their bytes are kept out.
 */
export function ruleCaptureTokens(
  call: { value: unknown; usage: { totalTokens: number } | null },
  openPlanItems: readonly unknown[],
): number {
  if (call.usage === null) return 0;
  const returned = call.value as { planItems?: unknown; closedPlanItems?: unknown } | null;
  const listBytes = (value: unknown) =>
    Array.isArray(value) && value.length > 0 ? Buffer.byteLength(JSON.stringify(value)) : 0;
  const planBytes =
    listBytes(openPlanItems) +
    listBytes(returned?.planItems) +
    listBytes(returned?.closedPlanItems);
  return call.usage.totalTokens - Math.min(Math.max(0, call.usage.totalTokens), planBytes);
}
