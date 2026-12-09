import { useState } from "react";

/**
 * Which items of a list arrive, for `useItemSpace`: the items the list opens with show at once,
 * and every other one opens its space and fades in (ADE motion, "Coming and going"). A key the
 * list opened with counts as first only while its item stays: once the item leaves, it comes back
 * as an arrival. Lists that kept the keys they opened with mounted such an item whole, so a
 * working agent that stopped and started again snapped into its row's marks at full width
 * (pli_171c0b9e).
 */
export function useArrivals<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): (key: string) => boolean {
  const [first, setFirst] = useState<ReadonlySet<string>>(() => new Set(items.map(keyOf)));
  const present = new Set(items.map(keyOf));
  if ([...first].some((key) => !present.has(key)))
    setFirst(new Set([...first].filter((key) => present.has(key))));
  return (key) => !first.has(key);
}
