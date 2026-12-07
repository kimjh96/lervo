// How large one freshness generation request may be. The candidate's token budget bounds the
// request before the call: the document gets at most half of it, the evidence shrinks to what is
// left, and a request still over the bound is never sent.
import { buildFreshnessEvidenceBundle } from "./freshness-evidence-bundle.js";
import { freshnessGenerationRequestBytes } from "./freshness-generation.js";

/**
 * Estimated tokens per request byte, as `freshnessGenerationRequestBytes` measures a request. Not
 * a tokenizer: a structured answer takes more than one provider turn, and each turn is charged.
 * On the 31 Claude generation calls whose bundle was still in CAS on 2026-12-07, the most charged
 * was 1.16 tokens per request byte. Codex is unobserved.
 */
const ESTIMATED_TOKENS_PER_REQUEST_BYTE = 1.5;
/** Rebuilds with a smaller evidence ceiling before the request is judged as it is. */
const MAXIMUM_REBUILDS = 3;
/** Evidence bytes become more request bytes once JSON escapes them. */
const EVIDENCE_REQUEST_SHARE = 0.8;

/** The token estimate for a request of `bytes` bytes. */
export function freshnessEstimatedTokens(bytes: number): number {
  return Math.ceil(bytes * ESTIMATED_TOKENS_PER_REQUEST_BYTE);
}

/** The most request bytes whose estimate stays within `maximumTokens`. */
export function freshnessRequestBytesBound(maximumTokens: number): number {
  return Math.floor(maximumTokens / ESTIMATED_TOKENS_PER_REQUEST_BYTE);
}

/**
 * Builds the generation bundle whose request fits `maximumTokens`: a document over half the
 * request bound is windowed, and while the request is over the bound the evidence is rebuilt
 * under a ceiling smaller by the overrun. `estimatedTokens` is the estimate of the request as
 * built; above `maximumTokens`, the caller defers the finding without a call (ADR-0751).
 */
export async function buildBoundedFreshnessBundle(
  input: Omit<
    Parameters<typeof buildFreshnessEvidenceBundle>[0],
    "maximumEvidenceBytes" | "maximumDocumentBytes"
  > & { maximumTokens: number },
): Promise<Awaited<ReturnType<typeof buildFreshnessEvidenceBundle>> & { estimatedTokens: number }> {
  const { maximumTokens, ...request } = input;
  const bound = freshnessRequestBytesBound(maximumTokens);
  let maximumEvidenceBytes: number | undefined;
  for (let rebuilds = 0; ; rebuilds += 1) {
    const built = await buildFreshnessEvidenceBundle({
      ...request,
      maximumDocumentBytes: Math.floor(bound / 2),
      ...(maximumEvidenceBytes === undefined ? {} : { maximumEvidenceBytes }),
    });
    const bytes = freshnessGenerationRequestBytes(built.bundle);
    const result = { ...built, estimatedTokens: freshnessEstimatedTokens(bytes) };
    if (bytes <= bound || rebuilds === MAXIMUM_REBUILDS) return result;
    const used = built.evidence.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0);
    const next = Math.floor((used - (bytes - bound)) * EVIDENCE_REQUEST_SHARE);
    if (next <= 0) return result;
    maximumEvidenceBytes = next;
  }
}
