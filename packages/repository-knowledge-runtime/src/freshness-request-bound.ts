// How large one freshness generation request may be. The candidate's token budget bounds the
// request before the call: the document gets at most half of it, the evidence shrinks to what is
// left, and a request still over the bound is never sent. Evidence cut to fit is rebuilt whole and
// split by changed path when every path's whole evidence fits a page (ADR-0754), and a request the
// document keeps over the bound is split by the document's sections (ADR-0780).
import { freshnessDependenciesFit } from "./freshness-dependencies.js";
import {
  buildFreshnessEvidenceBundle,
  type FreshnessEvidenceBundleV1,
} from "./freshness-evidence-bundle.js";
import { freshnessGenerationRequestBytes } from "./freshness-generation.js";
import { freshnessRequestPages } from "./freshness-request-pages.js";

/**
 * Estimated tokens per request byte, as `freshnessGenerationRequestBytes` measures a request. The
 * candidate budget pays for the generation call, then the assessment of a no-change finding or the
 * one or two cross-check rounds of an edit or archive (ADR-0561). On 2026-12-07 generation and
 * assessment together were charged at most 1.131 tokens per generation request byte, and one call
 * at most 0.610 (ADR-0756); no cross-check round was measured, and Codex is unobserved.
 */
const ESTIMATED_TOKENS_PER_REQUEST_BYTE = 1.5;
/** Rebuilds with a smaller evidence ceiling before the request is judged as it is. */
const MAXIMUM_REBUILDS = 3;
/** Evidence bytes become more request bytes once JSON escapes them. */
const EVIDENCE_REQUEST_SHARE = 0.8;

/** The part of a request that one file's change may take whole when files are listed (ADR-1218). */
const LISTED_FILE_DIVISOR = 2;

/** The token estimate for a request of `bytes` bytes. */
export function freshnessEstimatedTokens(bytes: number): number {
  return Math.ceil(bytes * ESTIMATED_TOKENS_PER_REQUEST_BYTE);
}

/** The most request bytes whose estimate stays within `maximumTokens`. */
export function freshnessRequestBytesBound(maximumTokens: number): number {
  return Math.floor(maximumTokens / ESTIMATED_TOKENS_PER_REQUEST_BYTE);
}

type BuiltBundle = Awaited<ReturnType<typeof buildFreshnessEvidenceBundle>>;

/**
 * Builds the generation bundle whose request fits `maximumTokens`: a document over half the
 * request bound is windowed, and while the request is over the bound the evidence is rebuilt
 * under a ceiling smaller by the overrun. `estimatedTokens` is the estimate of the request as
 * built; above `maximumTokens`, the caller defers the finding without a call (ADR-0751). `whole`
 * is the first build, under the default evidence ceiling.
 */
export async function buildBoundedFreshnessBundle(
  input: Omit<
    Parameters<typeof buildFreshnessEvidenceBundle>[0],
    "maximumEvidenceBytes" | "maximumDocumentBytes"
  > & { maximumTokens: number },
): Promise<BuiltBundle & { estimatedTokens: number; whole: BuiltBundle }> {
  const { maximumTokens, ...request } = input;
  const bound = freshnessRequestBytesBound(maximumTokens);
  let maximumEvidenceBytes: number | undefined;
  let whole: BuiltBundle | undefined;
  for (let rebuilds = 0; ; rebuilds += 1) {
    const built = await buildFreshnessEvidenceBundle({
      ...request,
      maximumDocumentBytes: Math.floor(bound / 2),
      ...(maximumEvidenceBytes === undefined ? {} : { maximumEvidenceBytes }),
    });
    whole ??= built;
    const bytes = freshnessGenerationRequestBytes(built.bundle);
    const result = { ...built, estimatedTokens: freshnessEstimatedTokens(bytes), whole };
    if (bytes <= bound || rebuilds === MAXIMUM_REBUILDS) return result;
    const used = built.evidence.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0);
    const next = Math.floor((used - (bytes - bound)) * EVIDENCE_REQUEST_SHARE);
    if (next <= 0) return result;
    maximumEvidenceBytes = next;
  }
}

/**
 * The bundle a finding's candidate names and the requests it is asked over (ADR-0754). The whole
 * bundle, built under the default evidence ceiling with nothing cut, is asked over its pages when
 * the bound cut the evidence of a finding with no unresolved reference, or when the bounded
 * request is still over the bound (ADR-0780); `estimatedTokens` is then the largest page's.
 * Otherwise the bounded bundle is its own only request, and the caller judges it as ADR-0751 does.
 * ADR-1134: when the files of the changed folders are too many to bind, the folders are listed, and
 * a list that needs more than one request goes only with the changes of the files the document speaks of.
 */
async function requestsWithFolders(
  input: Parameters<typeof buildBoundedFreshnessBundle>[0],
): Promise<FreshnessRequests> {
  let built = await buildBoundedFreshnessBundle(input);
  if (
    built.whole.bundle.directories.some(({ listing }) => listing === undefined) &&
    !freshnessDependenciesFit(input.finding, built.whole.bundle.evidence)
  )
    built = await buildBoundedFreshnessBundle({ ...input, folders: "listed" });
  const requests = requestsOf(built, input.maximumTokens);
  if (
    (requests.pages.length === 1 && requests.estimatedTokens <= input.maximumTokens) ||
    !built.whole.bundle.directories.some(({ listing }) => listing !== undefined)
  )
    return requests;
  return requestsOf(
    await buildBoundedFreshnessBundle({ ...input, folders: "listed_named" }),
    input.maximumTokens,
  );
}

/**
 * ADR-1218: the requests of a question whose changes all go whole when at most `maximumRequests`
 * carry them; otherwise each file whose change is too large to stand beside the document in one
 * request is told by a list, and the others still go whole.
 */
export async function buildFreshnessRequests({
  maximumRequests,
  ...input
}: Parameters<typeof buildBoundedFreshnessBundle>[0] & {
  maximumRequests: number;
}): Promise<FreshnessRequests> {
  const whole = await requestsWithFolders(input);
  const { bundle, pages, estimatedTokens } = whole;
  const isCut = bundle.evidenceTruncated && bundle.unresolvedReferences.length === 0;
  if (!isCut && estimatedTokens <= input.maximumTokens && pages.length <= maximumRequests)
    return whole;
  const listed = await requestsWithFolders({
    ...input,
    maximumFileBytes: Math.floor(
      freshnessRequestBytesBound(input.maximumTokens) / LISTED_FILE_DIVISOR,
    ),
  });
  return listed.bundle.changedPaths.some(({ listing }) => listing !== undefined) ? listed : whole;
}

type FreshnessRequests = BuiltBundle & {
  estimatedTokens: number;
  pages: FreshnessEvidenceBundleV1[];
};

/** The whole bundle over its pages, or the bounded bundle as its own only request. */
function requestsOf(
  { whole, ...bounded }: Awaited<ReturnType<typeof buildBoundedFreshnessBundle>>,
  maximumTokens: number,
): FreshnessRequests {
  const cut = bounded.bundle.evidenceTruncated && bounded.bundle.unresolvedReferences.length === 0;
  const pages =
    (cut || bounded.estimatedTokens > maximumTokens) && !whole.bundle.evidenceTruncated
      ? freshnessRequestPages(whole.bundle, freshnessRequestBytesBound(maximumTokens))
      : null;
  if (pages === null) return { ...bounded, pages: [bounded.bundle] };
  return {
    ...whole,
    pages,
    estimatedTokens: Math.max(
      ...pages.map((page) => freshnessEstimatedTokens(freshnessGenerationRequestBytes(page))),
    ),
  };
}
