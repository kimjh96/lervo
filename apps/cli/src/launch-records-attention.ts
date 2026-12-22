// The owner's notice of launch-record files that did not read and were set aside (ADR-0869).
import type { LaunchRecordsSetAsideAttentionItemV1 } from "@lervo/application-contract";

import { SET_ASIDE_FILE_LIMIT, type SetAsideFile } from "./hosted-launch-set-aside.js";

/** One item for all kept files, `files` being oldest first; none when there is none. */
export function launchRecordsAttentionItems(
  files: readonly SetAsideFile[] | null | undefined,
): LaunchRecordsSetAsideAttentionItemV1[] {
  const oldest = files?.[0];
  if (files == null || oldest === undefined) return [];
  return [
    {
      schemaVersion: 1,
      kind: "launch_records_set_aside",
      itemId: "launch_records_set_aside",
      state: "action_required",
      paths: files.map(({ path }) => path),
      limit: SET_ASIDE_FILE_LIMIT,
      since: oldest.at.toISOString(),
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        "Lervo could not read its records of prepared sessions as a whole. It kept the file as it " +
        "was and went on from every record that still read, so those conversations stay in the " +
        "list. Only the kept file may name a conversation that is missing from the list. Remove " +
        `the file once none is missing. Lervo keeps the newest ${SET_ASIDE_FILE_LIMIT}.`,
    },
  ];
}

/** Who acts on the kept files, and what they do: only the owner knows which conversation is missing. */
export function launchRecordsStep(item: LaunchRecordsSetAsideAttentionItemV1) {
  return {
    actor: "owner",
    consequence: "owner_host_file" as const,
    waitingSince: item.since,
    recommendation: `Check that no conversation is missing from the list, then remove ${item.paths.join(", ")}`,
  };
}
