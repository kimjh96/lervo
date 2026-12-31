import { ANSWER_HELD, type ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { heldWords } from "../src/features/conversation/model/held-words";
import { mentionJudgments } from "../src/features/conversation/model/mention-judgments";
import { questionThreads } from "../src/features/conversation/model/question-fates";
import { type LaneItems, recordedSender, roomView } from "../src/features/conversation/model/room";
import { rowReads, type RowReads, sameReads } from "../src/features/conversation/view/row-reads";

const LEAD = "agt_ada";
const MEMBER = "agt_ben";
const NONE: ReadonlySet<string> = new Set();
let clock = 0;
const base = (itemId: string) => ({ itemId, createdAtMs: (clock += 1000), state: "complete" });
const item = (fields: object) => fields as ConversationItem;
const says = (id: string, text = id) => item({ ...base(id), kind: "agent_message", text });
const user = (id: string) => item({ ...base(id), kind: "user_message", text: id });
const held = (id: string) =>
  item({ ...base(id), kind: "lervo_notice", code: ANSWER_HELD, parameters: {} });
/** The core's line that backs a name in the message before it. */
const backs = (id: string, agentId: string) =>
  item({
    ...base(id),
    kind: "lervo_notice",
    code: "work_mentions",
    parameters: { mention0: `${agentId} pli_1` },
  });
const asks = (id: string) =>
  item({
    ...base(id),
    kind: "question",
    text: id,
    choices: {
      requestId: "req_1",
      questions: [{ question: id, header: "", multiSelect: false, options: [] }],
    },
  });

const show = () => undefined;
const reveal = () => undefined;
const window = (items: readonly ConversationItem[]) => ({
  items,
  hasEarlier: false,
  hasLater: false,
});

/** What each row reads of one conversation, worked out again on each call as the view does it. */
function conversation() {
  const named: LaneItems = new WeakMap();
  return (lead: ConversationItem[], member: ConversationItem[] = [], over = NONE) => {
    const lanes =
      member.length === 0
        ? []
        : [{ agentId: MEMBER, sessionId: "ses_ben", window: window(member) }];
    const view = roomView(window(lead), LEAD, lanes, recordedSender, named);
    const { items } = view.window;
    const judgments = mentionJudgments(items, (id) => view.speakers.get(id) ?? LEAD);
    const folds = heldWords(items, NONE);
    const threads = questionThreads(view.lanes, true, view.copies);
    const questions = {
      threads,
      askerOf: (id: string) => view.speakers.get(id) ?? LEAD,
      shown: threads.waiting[0]?.itemId ?? null,
      show,
      reveal,
      focus: { seq: 0, to: "options" as const },
    };
    const room = { ...view, judgments };
    const reads = items.map((row) => rowReads(row, room, over, folds, questions));
    return { items, reads };
  };
}

/** The items shown before whose rows would be drawn again. */
function drawnAgain(
  before: ReturnType<ReturnType<typeof conversation>>,
  after: ReturnType<ReturnType<typeof conversation>>,
): string[] {
  return before.items.flatMap((was, index) => {
    const at = after.items.findIndex(({ itemId }) => itemId === was.itemId);
    const same = after.items[at] === was && sameReads(before.reads[index]!, after.reads[at]!);
    return same ? [] : [was.itemId];
  });
}

describe("what an arriving item leaves of the rows before it", () => {
  const lead = [
    user("u1"),
    asks("q1"),
    user("answer"),
    says("m1", "@Ben"),
    backs("b1", MEMBER),
    held("h1"),
    says("m2"),
    asks("q2"),
  ];

  it("is the same rows, when the lead is alone", () => {
    const read = conversation();
    expect(drawnAgain(read(lead), read([...lead, held("n1")]))).toEqual([]);
  });

  it("is the same rows, in a room whose items carry their session's name", () => {
    const read = conversation();
    const member = [says("r1"), says("r2")];
    const before = read(lead, member);
    expect(before.items.map(({ itemId }) => itemId)).toContain("ses_ben:r1");
    expect(drawnAgain(before, read([...lead], [...member, says("r3")]))).toEqual([]);
  });
});

describe("a row reads something else", () => {
  it("when its question is answered, and no other row does", () => {
    const read = conversation();
    const items = [user("u1"), asks("q1")];
    expect(drawnAgain(read(items), read([...items, user("answer")]))).toEqual(["q1"]);
  });

  it("when the answer it holds turns out late, as another agent's words before it arrive", () => {
    const read = conversation();
    const first = says("r1");
    const question = asks("q1");
    const between = says("r2");
    const items = [question, user("answer")];
    const again = drawnAgain(read(items, [first]), read(items, [first, between]));
    expect(again).toContain("answer");
  });

  /** What the row at `at` of `items` reads, and the same with one part of it another. */
  const differs = (items: ConversationItem[], at: number, other: (reads: RowReads) => RowReads) => {
    const reads = conversation()(items).reads[at]!;
    expect(sameReads(reads, other({ ...reads }))).toBe(false);
  };

  it("when another agent asked the question it answers", () => {
    differs([user("u1"), asks("q1"), user("answer")], 2, (reads) => ({
      ...reads,
      question: { ...reads.question!, askerId: MEMBER },
    }));
  });

  it("when the answer it holds is to another question", () => {
    differs([user("u1"), asks("q1"), user("answer")], 2, (reads) => {
      const answer = reads.question!.answer!;
      const question = { ...answer.question, text: "another" };
      return { ...reads, question: { ...reads.question!, answer: { ...answer, question } } };
    });
  });

  it("when the names its judgment leaves out are no longer judged", () => {
    differs([says("m1"), backs("b1", MEMBER)], 0, (reads) => ({
      ...reads,
      judgment: { ...reads.judgment!, judged: !reads.judgment!.judged },
    }));
  });

  it("when a record backs a name in its message, and no other row does", () => {
    const read = conversation();
    const items = [says("m1"), says("m2")];
    const before = read(items);
    const after = read([...items, backs("b1", MEMBER)]);
    expect(drawnAgain(before, after)).toEqual(["m2"]);
  });

  it("when the record behind a name in its message is another", () => {
    const read = conversation();
    const items = [says("m1"), says("m2")];
    const line = backs("b1", MEMBER);
    const other = item({ ...line, ...item({ parameters: { mention0: `${MEMBER} pli_2` } }) });
    expect(drawnAgain(read([...items, line]), read([...items, other]))).toContain("m2");
  });

  it("when it says nothing any more, and no other row does", () => {
    const read = conversation();
    const items = [says("m1"), says("m2")];
    expect(drawnAgain(read(items), read(items, [], new Set(["m1"])))).toEqual(["m1"]);
  });

  it("when the line it folds behind holds another message", () => {
    const read = conversation();
    const items = [user("u1"), says("m0"), held("h1"), says("m1")];
    expect(drawnAgain(read(items), read([...items, says("m2")]))).toContain("m1");
  });

  it("when an earlier item names its speaker instead", () => {
    const read = conversation();
    const member = [says("r1")];
    const items = [says("m1"), says("m2")];
    const before = read(items, member);
    expect(drawnAgain(before, read(items.slice(1), member))).toEqual(["m1", "m2"]);
  });
});
