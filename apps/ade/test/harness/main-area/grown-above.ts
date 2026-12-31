/**
 * Has each row laid out wholly above the view grow by `by` px, as one does whose words are read whole
 * or drawn anew. Answers how many did.
 */
function growAbove(by: number): number {
  const log = document.querySelector('[role="log"]');
  if (log === null) return 0;
  const { top } = log.getBoundingClientRect();
  const rows = [...log.querySelectorAll<HTMLElement>("[data-index]:not([data-aside])")];
  const above = rows
    .map((row) => ({ row, box: row.getBoundingClientRect() }))
    .filter(({ box }) => box.bottom <= top);
  for (const { row, box } of above) row.style.minHeight = `${box.height + by}px`;
  return above.length;
}

/** What a driver does to the rows above the view. */
export const grownAbove = { growAbove };
