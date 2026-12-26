// What an assessment of an owner turn costs the rule-capture budget.

/**
 * The tokens of one assessment that count against the rule-capture budget. ADR-0563 S2: practice,
 * plan context, and plan items are not owner-rule assessment work, so their bytes are kept out.
 */
export function ruleCaptureTokens(
  call: { value: unknown; usage: { totalTokens: number } | null },
  practice: { data: unknown } | null,
  openPlanItems: readonly unknown[],
): number {
  const addedPracticeTokens =
    practice === null || call.usage === null
      ? 0
      : Math.min(
          call.usage.totalTokens,
          Buffer.byteLength(JSON.stringify(practice.data)) +
            Buffer.byteLength(
              JSON.stringify((call.value as { practice?: unknown } | null)?.practice ?? null),
            ),
        );
  // ADR-0563 S2: plan context and items, like practice, are not owner-rule assessment work, so
  // their bytes are kept out of the rule-capture budget.
  const returned = call.value as { planItems?: unknown; closedPlanItems?: unknown } | null;
  const listBytes = (value: unknown) =>
    Array.isArray(value) && value.length > 0 ? Buffer.byteLength(JSON.stringify(value)) : 0;
  const planBytes =
    (openPlanItems.length === 0 ? 0 : Buffer.byteLength(JSON.stringify(openPlanItems))) +
    listBytes(returned?.planItems) +
    listBytes(returned?.closedPlanItems);
  const addedPlanTokens =
    call.usage === null
      ? 0
      : Math.min(Math.max(0, call.usage.totalTokens - addedPracticeTokens), planBytes);
  return (call.usage?.totalTokens ?? 0) - addedPracticeTokens - addedPlanTokens;
}
