import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { writerEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  parseClosedPlanItems,
  planItemOpen,
  resolvePlanItemReference,
  type ClosedPlanItem,
  type OpenPlanItemContext,
  type PlanItemEvidence,
} from "@lervo/repository-knowledge";

import {
  closePlanItem,
  PLAN_LEDGER_EVENT_SCHEMA_VERSION,
  readPlanLedger,
} from "./plan-ledger-store.js";

const execute = promisify(execFile);

/** How far evidence may predate its item: the turn that named the work can be queued this long. */
export const PLAN_EVIDENCE_LEAD_MS = 24 * 60 * 60 * 1000;

async function git(root: string, args: string[]): Promise<string | null> {
  try {
    const output = (
      await execute("git", ["-C", root, ...args], { maxBuffer: 4 * 1024 * 1024 })
    ).stdout.trim();
    return output === "" ? null : output;
  } catch {
    return null;
  }
}

/** The time a tag was made: the tagger date of an annotated tag, else its commit's time. */
async function tagTime(root: string, tag: string): Promise<number | null> {
  const seconds = await git(root, [
    "for-each-ref",
    "--format=%(if)%(taggerdate)%(then)%(taggerdate:unix)%(else)%(*committerdate:unix)%(committerdate:unix)%(end)",
    `refs/tags/${tag}`,
  ]);
  return seconds === null || !/^[0-9]+$/u.test(seconds) ? null : Number(seconds) * 1000;
}

/**
 * Whether the exchange itself names the evidence, a release by its exact tag. The provider may only
 * point at evidence the turn states; it never supplies its own.
 */
function exchangeNames(exchange: string, release: string): boolean {
  const tag = release.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`(?<![A-Za-z0-9._/-])${tag}(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9])`, "u").test(
    exchange,
  );
}

/**
 * The evidence Lervo itself checks for a proposed close, or null when nothing can be observed, the
 * exchange does not name it, or it predates the item by more than the queue lead.
 */
async function observableEvidence(
  root: string,
  release: string,
  exchange: string,
  capturedAt: number,
): Promise<PlanItemEvidence | null> {
  if (!exchangeNames(exchange, release) || !Number.isFinite(capturedAt)) return null;
  const at = await tagTime(root, release);
  return at === null || at < capturedAt - PLAN_EVIDENCE_LEAD_MS
    ? null
    : { kind: "release", ref: release, branch: null };
}

export interface PlanItemClosureResult {
  status: "closed" | "inactive" | "invalid";
  closedCount: number;
}

/**
 * ADR-0563: closes the shown open items an owner-turn assessment reports as finished or replaced.
 * A close is permanent, so each one is grounded:
 * - `done` closes only with evidence the exchange itself names and Lervo observes: a release tag no
 *   older than the item allows. A statement or a pull request never closes an item.
 * - One tag closes at most one item per response.
 * - `superseded` closes only for another shown item that stays open after this response, so two
 *   items never replace each other and the work never disappears.
 * - A reference names only an item the assessment was shown, never a ledger id.
 * Before schema 9 is active nothing is written; a close that fails skips that item only.
 */
export async function closePlanItemsFromAssessment(input: {
  storage: ProjectStorage;
  repositoryRoot: string;
  response: unknown;
  shown: readonly OpenPlanItemContext[];
  /** The owner turn and the preceding agent turn the assessment read. */
  exchange: readonly (string | null)[];
  now: Date;
}): Promise<PlanItemClosureResult> {
  if (
    writerEventSchemaVersion(input.storage.writableEventSchemaVersion) <
    PLAN_LEDGER_EVENT_SCHEMA_VERSION
  )
    return { status: "inactive", closedCount: 0 };
  let closes: ClosedPlanItem[];
  try {
    closes = parseClosedPlanItems(
      (input.response as { closedPlanItems?: unknown } | null)?.closedPlanItems,
    );
  } catch {
    return { status: "invalid", closedCount: 0 };
  }
  const exchange = input.exchange.filter((text): text is string => text !== null).join("\n");
  const resolved = closes.flatMap((close) => {
    const item = resolvePlanItemReference(input.shown, close.reference);
    return item === null ? [] : [{ close, item }];
  });
  // A replacement must survive this response: one that this response also closes is no replacement.
  const closing = new Set(resolved.map(({ item }) => item.itemId));
  // One tag finishes one piece of work: it closes one item per response.
  const used = new Set<string>();
  let closedCount = 0;
  for (const { close, item } of resolved) {
    try {
      const current = readPlanLedger(input.storage).items.get(item.itemId);
      if (current === undefined || !planItemOpen(current)) continue;
      if (close.state === "done") {
        if (close.release === null || used.has(close.release)) continue;
        const evidence = await observableEvidence(
          input.repositoryRoot,
          close.release,
          exchange,
          Date.parse(current.capturedAt),
        );
        if (evidence === null) continue;
        used.add(close.release);
        await closePlanItem(input.storage, {
          repositoryRoot: input.repositoryRoot,
          itemId: item.itemId,
          state: "done",
          reason: "The exchange finished this work.",
          evidence: [evidence],
          now: input.now,
        });
      } else {
        const replacement = resolvePlanItemReference(input.shown, close.supersededBy);
        if (replacement === null || closing.has(replacement.itemId)) continue;
        const live = readPlanLedger(input.storage).items.get(replacement.itemId);
        if (live === undefined || !planItemOpen(live)) continue;
        await closePlanItem(input.storage, {
          repositoryRoot: input.repositoryRoot,
          itemId: item.itemId,
          state: "superseded",
          reason: "The exchange replaced this work.",
          supersededBy: replacement.itemId,
          now: input.now,
        });
      }
      closedCount += 1;
    } catch {
      // Unverified evidence, an item closed meanwhile, or a failed write skips this item only.
    }
  }
  return { status: "closed", closedCount };
}
