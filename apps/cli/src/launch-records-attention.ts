// The report of launch-record files that did not read and were set aside (ADR-0869): what came back
// and what did not, after the fact. The owner acts only when their folder cannot be listed.
import type {
  LaunchRecordsRestoreV1,
  LaunchRecordsSetAsideAttentionItemV1,
} from "@lervo/application-contract";

import type { SetAsideReport } from "./hosted-launch-restores.js";
import { SET_ASIDE_FILE_LIMIT } from "./hosted-launch-set-aside.js";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** What came back from one file and what did not, in words. */
export function launchRecordsRestoreText(file: LaunchRecordsRestoreV1): string {
  if (file.restored === null || file.maybeLost === null)
    return "how many conversations came back or were lost is unknown";
  const names = file.named.map(({ workspaceId, title }) =>
    title === null ? workspaceId : `"${title}" (${workspaceId})`,
  );
  const unnamed = file.maybeLost - names.length;
  const maybeLost =
    file.maybeLost === 0
      ? "none known to be lost"
      : `${file.maybeLost} may be lost: ${names.join(", ")}${unnamed > 0 ? `, and ${unnamed} more` : ""}` +
        " (one may instead be an agent's part in a conversation, or a removed one)";
  return (
    `${plural(file.restored, "conversation")} kept in the list, ${maybeLost}` +
    (file.mayMissMore ? "; whether others were lost is unknown" : "")
  );
}

/**
 * One item for all `reports`, oldest first; none when there is none. Null reports could not be
 * listed: the item then says so, since a kept file may be there unseen.
 */
export function launchRecordsAttentionItems(
  reports: readonly SetAsideReport[] | null | undefined,
): LaunchRecordsSetAsideAttentionItemV1[] {
  if (reports === undefined || reports?.length === 0) return [];
  const base = {
    schemaVersion: 1,
    kind: "launch_records_set_aside",
    itemId: "launch_records_set_aside",
    limit: SET_ASIDE_FILE_LIMIT,
    actionOwner: "user",
    blocking: false,
  } as const;
  if (reports === null)
    return [
      {
        ...base,
        state: "action_required",
        files: null,
        since: null,
        requiresUserAction: true,
        instruction: UNLISTED_INSTRUCTION,
      },
    ];
  const files = reports.map(({ path, at, restore }) => ({
    path,
    setAsideAt: at.toISOString(),
    restored: restore?.restored ?? null,
    maybeLost: restore?.maybeLost ?? null,
    named: restore?.named.map((one) => ({ ...one })) ?? [],
    mayMissMore: restore?.mayMissMore ?? true,
  }));
  return [
    {
      ...base,
      state: "informational",
      files,
      since: files[0]!.setAsideAt,
      requiresUserAction: false,
      instruction:
        "Lervo could not read its records of prepared sessions as a whole, so it went on from " +
        `every record that still read: ${restoreTexts(files)}. ` +
        `Lervo keeps the newest ${SET_ASIDE_FILE_LIMIT} damaged files and removes older ones ` +
        `itself. ${REPORT_STEP}.`,
    },
  ];
}

/** Every file's outcome, oldest first. */
const restoreTexts = (files: readonly LaunchRecordsRestoreV1[]) =>
  files.map(launchRecordsRestoreText).join(". Another time: ");

const REPORT_STEP =
  "Mention it in the turn report; `lervo workspace sweep acknowledge` marks it seen";

const UNLISTED_INSTRUCTION =
  "Lervo could not list the folder that holds its records of prepared sessions, so whether it " +
  "kept a damaged record file there is unknown. Make the folder readable for your account.";

/** Who acts: nobody on a report, and the owner on a folder only their account can open. */
export function launchRecordsStep(item: LaunchRecordsSetAsideAttentionItemV1) {
  return item.files === null
    ? {
        actor: "owner",
        consequence: "owner_host_file" as const,
        waitingSince: item.since,
        recommendation: UNLISTED_INSTRUCTION,
      }
    : {
        actor: "hosted launch",
        consequence: null,
        waitingSince: item.since,
        // The reader sees this step, not the item's own instruction, so it carries the outcome.
        recommendation: `${restoreTexts(item.files)}. ${REPORT_STEP}`,
      };
}
