// What the tests of the judge of handed work share: the owner's words, one assignment that asks for
// less, and a provider that answers as told.
import type {
  OwnerRuleTurnAsk,
  OwnerWordsReading,
  TurnWrittenRecord,
} from "@lervo/repository-knowledge-runtime";

export const ownerSaid: OwnerWordsReading = {
  turns: [
    {
      messageId: "msg_1",
      saidAt: "2026-12-05T09:00:00.000Z",
      words: "용량 문제는 누구나 겪는 문제예요. 모두에게 고쳐 주세요.",
      cut: 0,
    },
  ],
  beyondBound: 0,
  unreadable: 0,
  unaddressed: 0,
};

export const givenOut: TurnWrittenRecord = {
  title: "Rust 폴더",
  doneWhen: "Rust 결과물만 줄어요",
  at: 0,
  assignment: {
    itemId: "pli_000000000000000000000001",
    createdAt: "2026-12-05T10:00:00.000Z",
    others: [],
  },
};

/** Answers the first call with `verdict` and confirms it, noting each call's stage in `calls`. */
export const scopeJudge =
  (verdict: "covers" | "narrower", calls: string[] = []): OwnerRuleTurnAsk =>
  async ({ stage }) => {
    calls.push(stage);
    const narrower = verdict === "narrower";
    return {
      status: "answered",
      value:
        stage === "check"
          ? { schemaVersion: 1, verdict: "narrower" }
          : {
              schemaVersion: 1,
              verdict,
              quote: narrower ? "모두에게 고쳐 주세요." : "",
              leftOut: narrower ? "Rust가 아닌 저장소가 빠졌어요." : "",
            },
    };
  };
