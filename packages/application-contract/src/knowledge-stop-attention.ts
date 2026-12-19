// ADR-0852 decision 7: a knowledge stop that ended before any turn was told of it.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * A window in the last seven days when knowledge upkeep was stopped and no prepared turn carried a
 * convergence stop line, so no one was told while it lasted. Overlapping stops of different
 * obligations form one window. The item shows on the first owner-facing attention read after the
 * window ends and is then marked reported, so a later read does not show it again. A stop whose
 * showing the event stream cannot tell never becomes an item.
 */
export interface KnowledgeStopUnshownAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "knowledge_stop_unshown";
  state: "informational";
  since: string;
  until: string;
  durationMilliseconds: number;
}
