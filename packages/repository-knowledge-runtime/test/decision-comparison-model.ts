import type * as Assessment from "../src/instruction-capture-assessment.js";
import type { GovernedCallDeferral } from "../src/instruction-capture-assessment.js";

type Verdict = "differs" | "same" | "unrelated";

export const OLDER_WORDS = "A caller waits ten minutes on every host.";
export const NEWER_WORDS = "A caller waits one minute on every host.";

const initial = () => ({
  /** Whether a call goes to the fixture's provider instead of this script. */
  live: false,
  status: "assessed" as "assessed" | "failed" | "deferred",
  /** Why a deferred call was put off. */
  deferral: "knowledge_foreground_yield" as GovernedCallDeferral,
  judge: "differs" as Verdict,
  confirm: "differs" as Verdict,
  asked: [] as string[],
  /** What each question showed, as JSON. */
  shown: [] as string[],
});

/** A scripted model: what it answers to each question, and every question it was asked. */
export const model = initial();
export const resetModel = () => Object.assign(model, initial());

/** Replaces the governed call of the module `vi.mock` names. */
export async function scriptedAssessment(
  original: () => Promise<unknown>,
): Promise<typeof Assessment> {
  const actual = (await original()) as typeof Assessment;
  return {
    ...actual,
    runGovernedCaptureCall: async (input) => {
      if (model.live) return actual.runGovernedCaptureCall(input);
      if (model.status === "deferred") return { status: "deferred", reason: model.deferral };
      const request = await input.request();
      const task = String(request.task);
      const { untrustedEntry } = request;
      model.asked.push(task);
      model.shown.push(JSON.stringify(untrustedEntry));
      if (model.status === "failed") return { status: "failed" };
      const entry = untrustedEntry as { olderRecords: { document: string }[] | string[] };
      const found = (verdict: Verdict) => ({
        verdict,
        olderQuote: OLDER_WORDS,
        newQuote: NEWER_WORDS,
        why: "Two lengths for one wait.",
      });
      const value = task.endsWith("pick")
        ? { schemaVersion: 1, documents: entry.olderRecords }
        : task.endsWith("judge")
          ? {
              schemaVersion: 1,
              results: (entry.olderRecords as { document: string }[]).map(({ document }) => ({
                document,
                ...found(model.judge),
              })),
            }
          : { schemaVersion: 1, ...found(model.confirm) };
      return { status: "assessed", value, usage: { totalTokens: 100 } } as Awaited<
        ReturnType<typeof actual.runGovernedCaptureCall>
      >;
    },
  };
}
