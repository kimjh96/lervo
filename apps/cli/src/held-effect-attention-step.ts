import type { OperatingAttentionItemV1 } from "@lervo/application-contract";

type HeldEffectItem = Extract<OperatingAttentionItemV1, { kind: "held_effect" }>;

const HELD_EFFECT_ACTOR: Readonly<Record<HeldEffectItem["effect"], string>> = {
  upgrade_knowledge: "repository upgrade",
  upgrade_terminal_integration: "repository upgrade",
  capability_install: "capability installer",
  repository_hold: "repository upgrade",
  provider_transcript_removal: "hosted session launch",
};

const HELD_EFFECT_INSPECT: Readonly<Record<HeldEffectItem["effect"], string>> = {
  upgrade_knowledge: "lervo upgrade",
  upgrade_terminal_integration: "lervo upgrade",
  capability_install: "lervo capability list",
  repository_hold: "lervo upgrade",
  provider_transcript_removal: "lervo application attention --json",
};

/** ADR-0561: a held foreground effect is Lervo debt retried by the next run, never owner work. */
export function heldEffectStep(item: HeldEffectItem) {
  return {
    actor: HELD_EFFECT_ACTOR[item.effect],
    waitingSince: item.since,
    recommendation:
      item.reasonCode === "owner_hold" || item.reasonCode === "owner_restored"
        ? "Held by the owner; lervo repository release --root <repository> releases it"
        : item.effect === "provider_transcript_removal"
          ? `Retry removing ${item.subject} at the agent's next launch after its session rests`
          : `Retry ${item.subject} once its plan or provider changes`,
    inspectCommand: HELD_EFFECT_INSPECT[item.effect],
  };
}
