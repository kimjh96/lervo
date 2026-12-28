// What a work call says as it goes out (ADR-0700): the record as it is, the last words of the turn
// that made its change, and who sent them; or the session it still waits for while that turn writes.
import {
  sameParty,
  shownResults,
  type WorkCall,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { crossedRelation, type CrossedRelation } from "./room-crossed-relation.js";
import type { RoomContext } from "./room-delivery.js";
import type { CallText } from "./work-call-forms.js";
import { callMessage, nameOf } from "./work-call-message.js";
import { workCallText } from "./work-call-text.js";
import { approvedCommitsOf } from "./work-landed.js";
import { questionsTold } from "./work-answer-words.js";
import type { LookContexts } from "./work-look-contexts.js";
import { wordsBeforeClose } from "./work-closed-words.js";
import { type KeptWords, keptWordsFor, ownWordsBy, saidWith } from "./work-move-words.js";
import type { OriginWords } from "./work-origin-words.js";
import { type OriginBlock, originsOf, originWordsBlocks } from "./work-origin-words-text.js";
import { questionAsked } from "./work-question-words.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";
import { resultCommits } from "./work-room-records.js";
import type { TurnWords } from "./work-room-words.js";
import { handedWaitDirectory, outputPath } from "./work-wait-files.js";

/** A call to make, with the conversation and the sessions of the agent it calls. */
export interface CallAt {
  readonly root: string;
  readonly ledger: WorkLedger;
  readonly call: WorkCall;
  readonly context: RoomContext;
  readonly opening: string | null;
  readonly sessions: readonly string[];
  readonly contexts: LookContexts;
}

/** The text a call starts or is told with, and who sent its words. */
export interface CallMade extends CallText {
  readonly shown: readonly WorkRecord[];
  readonly sender: string | null;
  readonly relation: CrossedRelation | undefined;
}

/** A call that waits for the session of the turn that made its change, still writing. */
export interface StillWriting {
  readonly writing: string;
}

/** Said when the words that came with the change stand under their own heading in the call. */
const WORDS_BELOW = "What they say about this work is below.";

/** Where the program of the record's run wait wrote, for the call its end makes (ADR-0730). */
function runWaitOutput(root: string, ledger: WorkLedger, itemId: string): string | null {
  const wait = ledger.waits.get(itemId);
  return wait?.on === "run" ? outputPath(handedWaitDirectory(root, itemId, wait.since)) : null;
}

/** Says each call: it reads the record, the words kept for it, and whether their turn still runs. */
export class CallTexts {
  constructor(
    private readonly ports: Pick<
      WorkRoomPorts,
      "runs" | "reasons" | "lastMessage" | "landed" | "ownerWords"
    >,
    /** The last words of the turns that made changes, as this process heard them end. */
    private readonly words: Pick<TurnWords, "of" | "writers">,
  ) {}

  /** ADR-0882: the owner's words the records come from, the called one first. */
  private async ownerWordsOf(
    root: string,
    records: readonly WorkRecord[],
  ): Promise<readonly OriginBlock[]> {
    const origins = originsOf(records);
    const read = this.ports.ownerWords;
    const words = await Promise.all(
      origins.shown.map(({ origin }): Promise<OriginWords> =>
        read === undefined
          ? Promise.resolve({ origin, unknown: "owner_words_unread", unreadable: 0 })
          : read(root, origin),
      ),
    );
    return originWordsBlocks(origins, words);
  }

  /**
   * The text of the call, with who sent its words. A change that came with its own words goes out
   * at once with them (pli_50ee5baf). Any other waits for the turn that made it, or another agent's
   * turn that changed the record, whose last words go with it: the session still writing.
   */
  async of(at: CallAt): Promise<CallMade | StillWriting> {
    const { root, ledger, call, context, opening, sessions, contexts } = at;
    const record = ledger.records.get(call.itemId)!;
    const exchanges = (await this.ports.reasons?.(call.itemId)) ?? [];
    const called = ledger.called.get(call.itemId) ?? 0;
    const last = ledger.causedBy.get(call.itemId);
    const others = last?.kind === "agent" && !sameParty(last, call.agent);
    const own = ownWordsBy(exchanges, {
      called,
      made: others ? call.made : null,
      to: call.agent,
    });
    const messages = keptWordsFor(exchanges, called, call.agent, "message");
    const said =
      own === null || opening !== null ? [] : messages.filter(({ by }) => sameParty(by, own));
    // Lervo's move from a closed conversation says nothing: the words before it are the call's.
    const kept: KeptWords | null =
      own === null
        ? (this.words.of(ledger, record, call.agent) ?? wordsBeforeClose(ledger, record, exchanges))
        : { by: own, text: said.map(({ text }) => text).join("\n\n") || WORDS_BELOW };
    const by = kept?.by ?? ledger.causedBy.get(call.itemId);
    const causing = by === undefined ? null : await sessionOf(contexts, by);
    // The ledger notes a change time with every record it holds, from the event or else the record's
    // creation; the same fallback keeps the type honest.
    const since = ledger.changedAt.get(call.itemId) ?? record.createdAt;
    // The turn that made the call is still writing; its last message goes with it. Once kept, its
    // words do not wait for the agent's later turns (pli_51776478), and neither do words that were
    // lost: only a turn that ran when the change was written made it (pli_da69b098).
    const writing =
      causing !== null && !sessions.includes(causing) && this.ports.runs(causing, since);
    if (kept === null && writing) return { writing: causing };
    // Another agent's turn that changed the record still runs: its words go with the call, also
    // when a change of the called agent's own came after it (Bora, #1074).
    for (const { writer, at } of this.words.writers(ledger, call.itemId, call.agent)) {
      const session = await sessionOf(contexts, writer);
      if (session === null || sessions.includes(session)) continue;
      // Words that came with its change go now; the rest of its turn is about other work.
      if (saidWith(exchanges, writer, at)) continue;
      if (this.ports.runs(session, at)) return { writing: session };
    }
    const shown = shownResults(ledger, record);
    const reasons = keptWordsFor(exchanges, called, call.agent, "reason");
    // pli_d1c21572: the answers to the agent's questions, with what each asked.
    const told = await questionsTold(ledger, record, call.agent, exchanges, this.ports.reasons);
    const message = await callMessage(
      (id) => contexts.of(id),
      { by, call, opening, kept: kept?.text ?? null },
      (addressed) => (causing === null ? null : this.ports.lastMessage(causing, since, addressed)),
    );
    const written = workCallText({
      ledger,
      record,
      shown,
      landed: await this.ports.landed(
        root,
        resultCommits([record, ...shown]),
        approvedCommitsOf(
          ledger,
          [record, ...shown].map(({ itemId }) => itemId),
        ),
      ),
      message,
      nameOf: (party) => nameOf(context, party),
      messages: messages.filter((message) => !said.includes(message)),
      problems: reasons,
      ...told,
      question: questionAsked(ledger, record, exchanges),
      waitOutput: runWaitOutput(root, ledger, call.itemId),
      ownerWords: await this.ownerWordsOf(root, [record, ...shown]),
    });
    // As `callMessage` names it: a change of the owner or of the called agent is Lervo's own word.
    const sender = by?.kind === "agent" && !sameParty(by, call.agent) ? by.agentId : null;
    const relation =
      message.source === undefined
        ? undefined
        : crossedRelation(
            context,
            (await contexts.of(message.source)) ?? { workspaceId: message.source },
          );
    return { ...written, shown, sender, relation };
  }
}

/** The session the agent works in, in its conversation as the look loaded it. */
async function sessionOf(contexts: LookContexts, party: WorkParty): Promise<string | null> {
  if (party.kind !== "agent") return null;
  return (await contexts.of(party.workspaceId))?.sessions.get(party.agentId) ?? null;
}
