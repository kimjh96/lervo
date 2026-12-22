// ADR-0809: an owner rule in force that takes its content from canonical document sections, which
// the independent check found no longer states what a changed or removed section says.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * The rule stays in force; restating or retiring it is Lervo's work, never the owner's. `sections`
 * names each diverged section by path and heading, never its text. It clears when a later check
 * agrees, the sections return to the agreed text, or the rule leaves force.
 */
export interface CitedSectionDivergedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "cited_section_diverged";
  state: "lervo_debt";
  ruleId: string;
  title: string;
  sections: Array<{ path: string; heading: string; reasonIds: string[] }>;
  /** The earliest time a section of the rule was found diverged. */
  divergedAt: string;
}
