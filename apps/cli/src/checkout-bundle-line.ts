import { messageText } from "@lervo/message-catalog";

import type { CheckoutBundleRefresh } from "./checkout-bundle-refresh.js";

/** The resident's log line about a checkout's generated knowledge that was not current. */
export function checkoutBundleLine(
  repository: string,
  refresh: Exclude<CheckoutBundleRefresh, { status: "current" }>,
): string {
  if (refresh.status === "rebuilt")
    return messageText("knowledgeBundle.rebuilt", { files: refresh.files, repository });
  if (refresh.status === "held")
    return messageText("knowledgeBundle.held", { code: refresh.code, repository });
  return messageText("knowledgeBundle.failed", {
    code: refresh.code,
    known: String(refresh.detail !== null),
    detail: refresh.detail ?? "",
    repository,
  });
}
