// A call that waits behind a held end (pli_76a1a262). A turn that ends while its command runs is
// held, and when the records do not hold that as a wait, rule 2 judges the end once the command
// ends. Until then every call to the session waited: on 2026-12-05 Mira's result for Yuna landed at
// 01:18:53Z, a minute after Yuna's turn ended beside a CI watch, and waited for the watch until the
// owner wrote at 01:20:00Z. Now such an end is judged as soon as a call for its idle agent is due,
// and the call then goes out.
import {
  pendingWorkCalls,
  sameParty,
  type WorkAgent,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import type { RoomContext } from "./room-delivery.js";
import type { EndedWorkTurn } from "./work-room.js";
import type { HeldEnds } from "./work-room-held-ends.js";
import { ownerDelegateOf } from "./work-room-deliveries.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";

/** Judges a held end of the session as its own turn's end. */
export type JudgeHeldEnd = (
  context: RoomContext,
  sessionId: string,
  ended: EndedWorkTurn,
) => Promise<void>;

/**
 * Judges every held end that holds a call of the repository due now for its agent, whose session runs no turn. An
 * end that cannot be saved stops holding calls by itself ({@link HeldEnds.saving}), and its session
 * is told that the end was not recorded: no turn end of its own does that here (rule_71ba2fb3).
 */
export async function judgeHeldEndsBehindCalls(
  ports: Pick<
    WorkRoomPorts,
    "ledger" | "unreadable" | "runs" | "now" | "unrecorded" | "ownerDelegate"
  >,
  root: string,
  held: HeldEnds,
  judge: JudgeHeldEnd,
): Promise<void> {
  const holding = held.holdingCalls().filter(({ sessionId }) => !ports.runs(sessionId));
  if (holding.length === 0) return;
  let ledger: WorkLedger;
  try {
    ledger = await ports.ledger(root);
  } catch (error) {
    ports.unreadable(root, error);
    return;
  }
  const delegate = await ownerDelegateOf(ports, root, ledger);
  const waiting = pendingWorkCalls(ledger, ports.now(), delegate).map(({ agent }) => agent);
  for (const { sessionId, ended, context } of holding) {
    const agent: WorkAgent = {
      kind: "agent",
      agentId: context.agentId,
      workspaceId: context.workspaceId,
    };
    if (!waiting.some((each) => sameParty(each, agent))) continue;
    await held
      .saving(sessionId, () => judge(context, sessionId, ended))
      .catch((error: unknown) => ports.unrecorded(sessionId, error));
  }
}
