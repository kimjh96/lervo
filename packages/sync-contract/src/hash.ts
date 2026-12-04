import { createHash } from "node:crypto";

import { canonicalJson } from "@lervo/event-contract";

export function syncContentHash(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}
