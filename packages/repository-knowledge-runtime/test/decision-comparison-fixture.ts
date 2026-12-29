import { rm } from "node:fs/promises";

import {
  decisionTextHash,
  openDecisionComparisonStore,
  type DecisionComparisonStore,
} from "@lervo/repository-knowledge";
import { onTestFinished } from "vitest";

import { runBackLinkStep } from "../src/back-link-step.js";
import { PASS_MILLISECONDS } from "../src/beside-cycles-pace.js";
import { runDecisionComparisonPass } from "../src/decision-comparison-pass.js";
import { seenDecisionRequests } from "../src/decision-comparison-requests.js";
import { NEWER_WORDS, OLDER_WORDS } from "./decision-comparison-model.js";
import { freshnessFixture } from "./freshness-fixture.js";
import { testNow } from "./utc-day-clock.js";

export const OLDER = "docs/specs/decisions/0001-wait.md";
export const NEWER = "docs/specs/decisions/0002-limit.md";
export const LINE = "Amended by: [ADR-0002](0002-limit.md)\n";
const PADDING = "The decision holds for every repository.\n".repeat(6);
export const record = (adr: string, title: string, words: string, status = "accepted") =>
  `# ADR-${adr}: ${title}\n\nStatus: \`${status}\`\nDecision date: 2026-11-01\n\n## Decision\n\n${words}\n${PADDING}`;
export const olderRecord = record("0001", "Wait", OLDER_WORDS);
export const newerRecord = record("0002", "Limit", NEWER_WORDS);

export interface PassOptions {
  /** Spends the pass's time in its first rest, so what follows one call can be seen. */
  oneCall?: boolean;
  /** Runs in each rest, where what happens outside a pass meets it. */
  whileResting?: () => void;
  signal?: AbortSignal;
}

export async function setup(records: Record<string, string>) {
  const f = await freshnessFixture();
  onTestFinished(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  for (const [path, content] of Object.entries(records)) await f.write(path, content);
  await f.commit("docs: decisions");
  let now = new Date(testNow());
  const later = (milliseconds: number) => (now = new Date(now.getTime() + milliseconds));
  const seen = seenDecisionRequests();
  const rests: number[] = [];
  return {
    f,
    root: f.storage.paths.repositoryRoot,
    later,
    now: () => now,
    /** How long each rest of every pass was to take. */
    rests,
    pass: ({ oneCall = false, whileResting, signal }: PassOptions = {}) =>
      runDecisionComparisonPass(
        {
          storage: f.storage,
          provider: "claude",
          executable: f.executable,
          admissionDirectory: f.admissionDirectory,
          signal: signal ?? new AbortController().signal,
          liveWorkPending: async () => false,
          now: () => now,
        },
        seen,
        async (milliseconds) => {
          rests.push(milliseconds);
          later(oneCall ? PASS_MILLISECONDS : milliseconds);
          whileResting?.();
        },
      ),
    backLinks: () =>
      runBackLinkStep({
        storage: f.storage,
        now: () => now,
        convergence: { state: "current" as const },
      }),
  };
}

export function inStore<T>(root: string, use: (store: DecisionComparisonStore) => T): T {
  const store = openDecisionComparisonStore(root, "create", { now: new Date(testNow()) })!;
  try {
    return use(store);
  } finally {
    store.close();
  }
}

export const states = (root: string) =>
  inStore(root, (store) =>
    store
      .pairs(decisionTextHash(newerRecord, "0002"))
      .map(({ older, state }) => [older, state] as const),
  );
