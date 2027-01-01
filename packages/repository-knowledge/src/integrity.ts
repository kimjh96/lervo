import { createHash } from "node:crypto";

import { inOneOrder } from "@lervo/name-order-contract";

export function sha256(value: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => inOneOrder(left, right))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

export const STABLE_ID_DIGITS = 24;

export function stableId(prefix: string, value: unknown, length = STABLE_ID_DIGITS): string {
  return stableIdOfJson(prefix, [canonicalJson(value)], length);
}

/** The id `stableId` gives the value whose canonical JSON is these parts, one after another. */
export function stableIdOfJson(
  prefix: string,
  canonicalParts: Iterable<string | Uint8Array>,
  length = STABLE_ID_DIGITS,
): string {
  const hash = createHash("sha256");
  for (const part of canonicalParts) hash.update(part);
  return `${prefix}_${hash.digest("hex").slice(0, length)}`;
}
