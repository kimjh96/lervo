// What harvest left out, for attention (knowledge-store.md "Convergence under store authority").
// The record holds the current set: a skip that no longer occurs is gone, and one that repeats
// keeps the time it was first seen, so the same path and content is reported once.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import { canonicalJson } from "@lervo/repository-knowledge";

import type { KnowledgeStoreViewSkipReason } from "./knowledge-store-view-classify.js";
import type { KnowledgeStoreViewLocation } from "./knowledge-store-view-location.js";

export interface KnowledgeStoreViewSkip {
  path: string;
  contentHash: string | null;
  reason: KnowledgeStoreViewSkipReason;
  firstSeenAt: string;
}

export interface KnowledgeStoreViewSkips {
  schemaVersion: 1;
  observedAt: string;
  skipped: KnowledgeStoreViewSkip[];
}

function skipsPath(location: Pick<KnowledgeStoreViewLocation, "registrationPath">): string {
  return join(dirname(location.registrationPath), "skipped.json");
}

export async function readKnowledgeStoreViewSkips(
  location: Pick<KnowledgeStoreViewLocation, "registrationPath">,
): Promise<KnowledgeStoreViewSkips | null> {
  try {
    const value = JSON.parse(
      await readFile(skipsPath(location), "utf8"),
    ) as KnowledgeStoreViewSkips;
    return value.schemaVersion === 1 && Array.isArray(value.skipped) ? value : null;
  } catch {
    return null;
  }
}

export async function recordKnowledgeStoreViewSkips(
  location: Pick<KnowledgeStoreViewLocation, "registrationPath">,
  skipped: readonly Omit<KnowledgeStoreViewSkip, "firstSeenAt">[],
  now: Date,
): Promise<void> {
  const key = (skip: { path: string; contentHash: string | null }) =>
    `${skip.path}\0${skip.contentHash ?? ""}`;
  const previous = new Map(
    ((await readKnowledgeStoreViewSkips(location))?.skipped ?? []).map((skip) => [key(skip), skip]),
  );
  const current = new Map<string, KnowledgeStoreViewSkip>();
  for (const skip of skipped)
    current.set(key(skip), {
      ...skip,
      firstSeenAt: previous.get(key(skip))?.firstSeenAt ?? now.toISOString(),
    });
  const value: KnowledgeStoreViewSkips = {
    schemaVersion: 1,
    observedAt: now.toISOString(),
    skipped: [...current.values()].sort((left, right) => inOneOrder(key(left), key(right))),
  };
  const path = skipsPath(location);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, `${canonicalJson(value)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}
