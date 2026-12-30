import { messageText } from "@lervo/message-catalog";

import type { CheckoutBundleLeft, CheckoutBundleRefresh } from "./checkout-bundle-refresh.js";

/** What a look at a checkout's generated knowledge has to say. */
export type CheckoutBundleNews =
  Exclude<CheckoutBundleRefresh, { status: "current" }> | CheckoutBundleLeft;

const known = (detail: string | null) => ({
  known: String(detail !== null),
  detail: detail ?? "",
});

/** The resident's log line about a checkout's generated knowledge. */
export function checkoutBundleLine(repository: string, news: CheckoutBundleNews): string {
  switch (news.status) {
    case "rebuilt":
      return messageText("knowledgeBundle.rebuilt", { files: news.files, repository });
    case "held":
      return messageText("knowledgeBundle.held", { code: news.code, repository });
    case "failed":
      return messageText("knowledgeBundle.failed", {
        code: news.code,
        ...known(news.detail),
        repository,
      });
    case "left":
      return messageText("knowledgeBundle.left", {
        count: news.folders.length,
        folders: news.folders.join(", "),
        repository,
      });
    case "left_unread":
      return messageText("knowledgeBundle.leftUnread", {
        code: news.code,
        ...known(news.detail),
        repository,
      });
  }
}
