// Which of a store's events a work ledger fold reads. A kept fold holds only what these events came
// to, so the list is part of the fold's rules (ADR-1104, `work-ledger-fold-rules.mjs`).
import { PLAN_LEDGER_ITEM_EVENT_TYPES } from "@lervo/repository-knowledge";

/** ADR-0700: the events a store's work ledger is the fold of. */
export const WORK_LEDGER_EVENT_TYPES = [
  "plan.work.changed",
  "plan.work.called",
  "plan.work.undelivered",
  "plan.work.held",
  "plan.work.unbacked",
  "plan.work.backed",
  "plan.work.next",
  "plan.work.waiting",
  "plan.work.shown",
  "plan.work.pushed",
] as const;
/**
 * The events a read folds: the work events and the plan events, whose items the fold keeps with
 * the records, so a process that has read nothing reads the plan from the kept head too.
 */
export const WORK_LEDGER_FOLDED_EVENT_TYPES = [
  ...WORK_LEDGER_EVENT_TYPES,
  ...PLAN_LEDGER_ITEM_EVENT_TYPES,
] as const;
