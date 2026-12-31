// Which rules a session held at an earlier time (ADR-0908). A file a shell command wrote is found
// by a later look, and the provider may have emptied its context between the two. The file is
// checked against what the session held when it was written, never against the emptied set.
import type { WrittenFile } from "./checkout-changed-files.js";

/** The rules a session held until its context was emptied. */
export interface HeldRules {
  until: string;
  /** Each rule's entry in the delivered set, as it was. */
  rules: Record<string, string>;
}

/**
 * Emptied contexts remembered while a write is unproven. Every rule of a busy session takes about
 * 7 KB of its 512 KB state, and the first call after an emptying looks, so more than one is rare.
 * Beyond the bound the oldest goes; its files are then checked against the next one's rules.
 */
const MAXIMUM_HELD_BEFORE = 2;

const RULE_ID = /^rule_[a-f0-9]{24}$/u;

/** `earlier` with the rules of `delivered`, which the emptying at `now` takes away. */
export function heldUntil(
  earlier: readonly HeldRules[] | undefined,
  delivered: Readonly<Record<string, string>>,
  now: Date,
): HeldRules[] {
  const rules = Object.fromEntries(Object.entries(delivered).filter(([id]) => RULE_ID.test(id)));
  return [...(earlier ?? []), { until: now.toISOString(), rules }].slice(-MAXIMUM_HELD_BEFORE);
}

/** The files written while one set of rules was held. */
export interface WritesUnderRules {
  paths: string[];
  delivered: Readonly<Record<string, string>>;
}

/** `files` by the rules the session held when each was written, `delivered` being those it holds now. */
export function writesByHeldRules(
  files: readonly WrittenFile[],
  session: { delivered: Readonly<Record<string, string>>; heldBefore?: readonly HeldRules[] },
): WritesUnderRules[] {
  const contexts: { until: number; delivered: Readonly<Record<string, string>> }[] = [
    ...(session.heldBefore ?? []).map(({ until, rules }) => ({
      until: Date.parse(until),
      delivered: rules,
    })),
    { until: Number.POSITIVE_INFINITY, delivered: session.delivered },
  ];
  const paths = contexts.map(() => new Set<string>());
  for (const file of files)
    paths[contexts.findIndex((context) => file.at <= context.until)]!.add(file.path);
  return contexts.flatMap(({ delivered }, index) =>
    paths[index]!.size === 0 ? [] : [{ paths: [...paths[index]!], delivered }],
  );
}
