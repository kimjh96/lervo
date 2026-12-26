import type { ProjectStorage } from "@lervo/project-storage";

import { judgmentCostSection } from "./judgment-cost-section.js";
import { readKnowledgeRuleCiChecks } from "./knowledge-rule-enforcement-place.js";
import { readActionCheckRecords } from "./owner-rule-action-check-reads.js";
import { recordOwnerRuleCiResults } from "./owner-rule-ci-results.js";
import {
  runOwnerRuleDayReportCycle,
  type OwnerRuleDayReportCycleResult,
} from "./owner-rule-day-report-cycle.js";
import { readOwnerRuleDayReport, readReportedRules } from "./owner-rule-day-report.js";
import { ruleSendBackSection } from "./owner-rule-send-back-section.js";
import { readSendBackRecords } from "./owner-rule-send-back-store.js";
import { readRuleDeliveries } from "./rule-delivery-reads.js";
import { ruleDeliverySection } from "./rule-delivery-section.js";
import { scanSessionUsage } from "./session-usage-reads.js";

/**
 * ADR-0743: writes the previous day's rule report from the records this checkout and its host keep.
 * The cycle owns when a report is due and what goes into it; this names where each part is read.
 */
export async function reportPreviousOwnerRuleDay(
  storage: ProjectStorage,
  now: Date,
): Promise<OwnerRuleDayReportCycleResult> {
  const root = storage.paths.repositoryRoot;
  return runOwnerRuleDayReportCycle({
    root,
    now,
    rules: () => readReportedRules(root),
    ci: (day, rules) =>
      recordOwnerRuleCiResults({
        root,
        day,
        now,
        rules,
        ciChecks: () => readKnowledgeRuleCiChecks(root),
      }),
    actionChecks: (window) => readActionCheckRecords(root, window),
    judgmentCost: (day, entries) =>
      judgmentCostSection({
        root,
        day,
        entries,
        earlierReport: (earlier) => readOwnerRuleDayReport(root, earlier),
        scan: async (window) => scanSessionUsage(storage, window),
      }),
    ruleDeliveries: (day) =>
      ruleDeliverySection({
        day,
        earlierReport: (earlier) => readOwnerRuleDayReport(root, earlier),
        scan: (window) => readRuleDeliveries(root, window),
      }),
    sendBacks: (day, entries) =>
      ruleSendBackSection({ day, entries, read: (since) => readSendBackRecords(root, since) }),
  });
}
