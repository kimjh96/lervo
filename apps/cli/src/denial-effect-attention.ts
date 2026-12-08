// ADR-0761, the after-the-fact audit of denied effects: one `owner_rule_denial_missed` item per
// agent session and rule whose denial the hook missed, and one `denial_effects_unaudited` item
// while agent turns of the last two days were not read whole, or had a change under a denied
// directory that nothing ties to a call, or the audit record was not read.
import type {
  DenialEffectsUnauditedAttentionItemV1,
  OwnerRuleDenialMissedAttentionItemV1,
} from "@lervo/application-contract";
import {
  DENIAL_EFFECTS_PATH,
  readDenialEffects,
  type DenialEffectRecord,
} from "@lervo/repository-knowledge-runtime";

export type DenialEffectAttentionItem =
  OwnerRuleDenialMissedAttentionItemV1 | DenialEffectsUnauditedAttentionItemV1;

const base = {
  schemaVersion: 1,
  state: "observed",
  requiresUserAction: false,
  blocking: false,
} as const;

function missedItems(record: Extract<DenialEffectRecord, { status: "read" }>) {
  const groups = new Map<string, OwnerRuleDenialMissedAttentionItemV1>();
  for (const turn of record.turns)
    for (const miss of turn.misses) {
      const itemId = `owner_rule_denial_missed:${turn.sessionDigest}:${miss.ruleId}`;
      const group = groups.get(itemId);
      if (group !== undefined) {
        group.count += 1;
        continue;
      }
      groups.set(itemId, {
        ...base,
        kind: "owner_rule_denial_missed",
        itemId,
        actionOwner: "agent",
        agentId: turn.agentId,
        sessionDigest: turn.sessionDigest,
        provider: turn.provider,
        ruleId: miss.ruleId,
        title: miss.title,
        check: miss.check,
        count: 1,
        firstAt: miss.at,
        firstEffect: miss.effect,
        instruction: "",
      });
    }
  return [...groups.values()].map((item) => ({
    ...item,
    instruction: `Agent ${item.agentId}'s session ran ${item.count === 1 ? "a call" : `${item.count} calls`} that owner rule ${item.ruleId}'s \`${item.check}\` refuses, and the hook did not refuse ${item.count === 1 ? "it" : "them"}: ${item.firstEffect}. Undo the effect where it can be undone, and find why the hook let the call run.`,
  }));
}

function unauditedItem(
  record: Extract<DenialEffectRecord, { status: "read" }>,
): DenialEffectsUnauditedAttentionItemV1[] {
  const walkedPart = (turn: (typeof record.turns)[number]) =>
    turn.coverage !== "none" && (turn.pathsUnread?.length ?? 0) > 0;
  const untied = (turn: (typeof record.turns)[number]) => (turn.unattributed?.length ?? 0) > 0;
  const unread = record.turns.filter(
    (turn) => turn.coverage !== "whole" || walkedPart(turn) || untied(turn),
  );
  if (unread.length === 0) return [];
  const count = (test: (turn: (typeof unread)[number]) => boolean) => unread.filter(test).length;
  const provider = count((turn) => turn.unread === "provider");
  const transcript = count((turn) => turn.unread === "transcript");
  const tail = count((turn) => turn.coverage === "tail");
  const paths = count(walkedPart);
  const unattributed = count(untied);
  const parts = [
    ...(provider === 0 ? [] : [`${provider} whose provider records no tool output Lervo reads`]),
    ...(transcript === 0 ? [] : [`${transcript} whose transcript could not be read`]),
    ...(tail === 0 ? [] : [`${tail} read only in their last part`]),
    ...(paths === 0 ? [] : [`${paths} whose denied directory could not be walked whole`]),
    ...(unattributed === 0
      ? []
      : [
          `${unattributed} in which a denied directory changed while a call ran with nothing tying the change to the call`,
        ]),
  ];
  return [
    {
      ...base,
      kind: "denial_effects_unaudited",
      itemId: "denial_effects_unaudited",
      actionOwner: "user",
      provider,
      transcript,
      tail,
      paths,
      unattributed,
      since: unread.map((turn) => turn.at).sort()[0]!,
      unreadableRecord: null,
      instruction: `${unread.length} agent turn${unread.length === 1 ? "" : "s"} of the last two days ${unread.length === 1 ? "was" : "were"} not checked whole for effects a denial refuses: ${parts.join("; ")}. A breach in them is not known.`,
    },
  ];
}

/** The items the audit record raises at `now`; an unreadable record raises one of its own. */
export function denialEffectAttentionItems(
  record: DenialEffectRecord,
): DenialEffectAttentionItem[] {
  if (record.status === "unreadable")
    return [
      {
        ...base,
        kind: "denial_effects_unaudited",
        itemId: "denial_effects_unaudited",
        actionOwner: "user",
        provider: 0,
        transcript: 0,
        tail: 0,
        paths: 0,
        unattributed: 0,
        since: null,
        unreadableRecord: DENIAL_EFFECTS_PATH,
        instruction: `Lervo could not read ${DENIAL_EFFECTS_PATH}, so which agent turns did what a denial refuses is not known, and the audit writes nothing until it reads.`,
      },
    ];
  return [...missedItems(record), ...unauditedItem(record)];
}

/** A read that fails shows as an unreadable record, never as a record with nothing in it. */
export async function readDenialEffectAttention(
  repositoryRoot: string,
  now: Date,
  read: typeof readDenialEffects = readDenialEffects,
): Promise<DenialEffectAttentionItem[]> {
  const record = await read(repositoryRoot, now).catch((): DenialEffectRecord => ({
    status: "unreadable",
  }));
  return denialEffectAttentionItems(record);
}

/** Who acts on the item: the agent undoes a missed effect; the owner reads the rest. */
export function denialEffectStep(item: DenialEffectAttentionItem) {
  if (item.kind === "owner_rule_denial_missed")
    return {
      actor: "working agent",
      consequence: null,
      waitingSince: item.firstAt,
      recommendation: `Undo the effect where it can be undone, and find why the hook let a call ${item.ruleId} denies run`,
      inspectCommand: "lervo application attention --json",
    };
  if (item.unreadableRecord !== null)
    return {
      actor: "owner",
      consequence: "owner_host_file",
      waitingSince: null,
      recommendation: `Repair ${item.unreadableRecord} or move it aside; the audit starts a new record when it is gone`,
      inspectCommand: "lervo application attention --json",
    };
  return {
    actor: "owner",
    consequence: null,
    waitingSince: null,
    recommendation: "None asked: a breach in these turns is not known",
    inspectCommand: "lervo application attention --json",
  };
}

/** The one-line summary the attention report prints. */
export function denialEffectSummary(item: DenialEffectAttentionItem): string {
  if (item.kind === "owner_rule_denial_missed")
    return `${item.agentId} · ${item.ruleId} · ${item.count} missed · first ${item.firstAt} · ${item.firstEffect}`;
  if (item.unreadableRecord !== null) return `${item.unreadableRecord} not read`;
  const paths = item.paths === 0 ? "" : ` · paths ${item.paths}`;
  const untied = item.unattributed === 0 ? "" : ` · unattributed ${item.unattributed}`;
  return `provider ${item.provider} · transcript ${item.transcript} · tail ${item.tail}${paths}${untied} · since ${item.since}`;
}
