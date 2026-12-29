import { messageText } from "@lervo/message-catalog";

import type {
  LearnedEffectNotice,
  LearnedNotice,
  LearnedNoticeEntry,
} from "./learned-notice-state.js";

const MAXIMUM_LINE_BYTES = 480;

/** What a prompt says while the cursor of what was shown cannot be opened or moved aside. */
export const LEARNED_NOTICE_CURSOR_UNREAD =
  "Lervo (ADR-0549): learned_notice_cursor_unread: how far the learned notice was shown could not be read, so the notice waits until .lervo/state/learned-notice-cursor.json can be opened or moved aside.";

function singleLine(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]/gu, " ");
}

function ruleId(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/u, "");
}

/** ADR-0561 notice fields in one clause: why, who agreed, and the undo command. */
function noticeClause(notice: LearnedEffectNotice): string {
  const reviewers = notice.crossCheck.reviewers.length
    ? ` by ${notice.crossCheck.reviewers.join(", ")}`
    : "";
  return `reason ${notice.reason}; cross-check ${notice.crossCheck.verdict}${reviewers}; undo: ${notice.undo}`;
}

/** The kept rules, without those the line already names for sentences that hold again. */
function keptBesideReturned(entry: LearnedNoticeEntry): string[] {
  return (entry.kept ?? []).filter((id) => entry.returned?.includes(id) !== true);
}

/** Each kept rule with why it stayed, when the store recorded why (ADR-0782). */
function keptRules(entry: LearnedNoticeEntry): string {
  return keptBesideReturned(entry)
    .map((id) => {
      const reason = entry.keptReasons?.[id];
      return reason === undefined ? id : `${id} (${reason})`;
    })
    .join(", ");
}

function storedRule(entry: LearnedNoticeEntry): string {
  const ids = (paths: readonly string[] = []) => paths.map(ruleId).join(", ");
  return messageText("ownerRule.learned.stored", {
    titled: entry.title === null ? "no" : "yes",
    title: entry.title ?? "",
    path: entry.path,
    replacedCount: entry.replaced?.length ?? 0,
    replaced: ids(entry.replaced),
    partlyCount: entry.partlyReplaced?.length ?? 0,
    partly: ids(entry.partlyReplaced),
    returnedCount: entry.returned?.length ?? 0,
    returned: (entry.returned ?? []).join(", "),
    text: entry.textUnread === true ? "unread" : "read",
    profile: entry.profileUnread === true ? "unread" : "read",
    keptCount: keptBesideReturned(entry).length,
    kept: keptRules(entry),
  });
}

function describe(entry: LearnedNoticeEntry): string {
  const name = entry.title === null ? entry.path : `"${entry.title}" (${entry.path})`;
  if (entry.kind === "owner_rule" && entry.review !== undefined)
    return messageText("ownerRule.learned.reviewed", {
      outcome: entry.review.outcome,
      ruleId: ruleId(entry.path),
      by: entry.review.by ?? "",
      returnedCount: entry.returned?.length ?? 0,
      returned: (entry.returned ?? []).join(", "),
      profile: entry.profileUnread === true ? "unread" : "read",
    });
  if (entry.kind === "owner_rule" && entry.changeUnread === true)
    return messageText("ownerRule.learned.changeUnread", { ruleId: ruleId(entry.path) });
  if (entry.kind === "owner_rule" && entry.retired === true)
    return `retired owner rule ${ruleId(entry.path)}`;
  if (entry.kind === "owner_rule" && entry.scope !== undefined) {
    const id = ruleId(entry.path);
    const { scope } = entry;
    if (scope.outcome === "unsure")
      return `kept owner rule ${id} for every action: its scope derivation was unsure (${scope.reasonIds.join(", ")})`;
    const where = [...scope.paths, ...scope.actions];
    if (scope.everyReply === true)
      return `placed owner rule ${id} in every reply: it ends each prompt and tool answer (undo: lervo knowledge rules restore ${id} --scope)`;
    return where.length === 0
      ? `confirmed owner rule ${id} applies to every action`
      : `scoped owner rule ${id} to ${where.slice(0, 2).join(", ")}${where.length > 2 ? ` and ${where.length - 2} more` : ""} (undo: lervo knowledge rules restore ${id} --scope)`;
  }
  if (entry.kind === "owner_rule") return storedRule(entry);
  if (entry.kind === "skill") return `skill ${entry.title ?? entry.path}`;
  if (entry.kind === "freshness" && entry.freshness !== undefined)
    return `${entry.freshness.effect === "archive" ? "archived" : "refreshed"} ${entry.path} (${noticeClause(entry.freshness)})`;
  if (entry.kind === "effect" && entry.effect !== undefined) {
    const targets = entry.effect.targets.length
      ? ` on ${entry.effect.targets.slice(0, 2).join(", ")}${entry.effect.targets.length > 2 ? ` and ${entry.effect.targets.length - 2} more` : ""}`
      : "";
    return `applied ${entry.effect.effect.replaceAll("_", " ")}${targets} (${noticeClause(entry.effect)})`;
  }
  if (entry.kind === "canonical")
    return `canon ${name} from development${entry.links.length ? `, links ${entry.links.join(", ")}` : ""}`;
  return `updated ${entry.path}`;
}

/**
 * ADR-0687: a store that holds the rules and could not be read is said, never left to read as
 * nothing learned (rule_71ba2fb3).
 */
function unreadClause(notice: LearnedNotice): string {
  return notice.storeUnread === undefined
    ? ""
    : `Lervo could not read the knowledge store (${notice.storeUnread.reason}), so owner rules it holds are not counted here; check: lervo knowledge rules. `;
}

/**
 * ADR-0549: one information line, never a task. Owner rules, skills, and canon come before
 * background updates; whole items survive the byte cap and the rest are counted.
 */
export function formatLearnedNotice(notice: LearnedNotice): string | null {
  const total = Object.values(notice.counts).reduce((sum, count) => sum + count, 0);
  const unread = unreadClause(notice);
  if (total === 0) return unread === "" ? null : unread.trimEnd();
  const order: LearnedNoticeEntry["kind"][] = [
    "owner_rule",
    "skill",
    "canonical",
    "freshness",
    "effect",
    "updated",
  ];
  const entries = [...notice.entries].sort(
    (left, right) => order.indexOf(left.kind) - order.indexOf(right.kind),
  );
  const head = `${unread}Lervo learned since it last reported (information, no action needed): `;
  const older = notice.omittedCommits
    ? `; ${notice.omittedCommits} older commits not itemized`
    : "";
  // ADR-0561: a stored owner rule is reported after the fact together with its undo.
  const undo = entries.some(
    (entry) =>
      entry.kind === "owner_rule" &&
      entry.retired !== true &&
      entry.scope === undefined &&
      entry.changeUnread === undefined &&
      entry.review === undefined,
  )
    ? "; undo a rule: lervo knowledge instruction retire <rule-id>"
    : "";
  // ADR-0687: rules the store holds made no commit; the rule list shows them.
  const rules = notice.storeThrough === undefined ? "" : ", lervo knowledge rules";
  const tail = `${older}${undo}; details: git log --author=knowledge@lervo.invalid${rules}.`;
  const parts: string[] = [];
  for (const entry of entries) {
    const next = singleLine(describe(entry));
    const remaining = total - parts.length - 1;
    const omitted = remaining > 0 ? `; ${remaining} more` : "";
    if (Buffer.byteLength(head + [...parts, next].join("; ") + omitted + tail) > MAXIMUM_LINE_BYTES)
      break;
    parts.push(next);
  }
  const omitted = total - parts.length;
  return `${head}${parts.join("; ")}${omitted > 0 ? `${parts.length ? "; " : ""}${omitted} more` : ""}${tail}`;
}
