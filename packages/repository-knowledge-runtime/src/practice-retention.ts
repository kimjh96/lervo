import { sanitizePracticeText } from "@lervo/repository-knowledge";
import {
  practiceFunnel,
  type PracticeCandidate,
  type PracticeCandidateState,
  type PracticeState,
} from "./practice-state.js";

const DAY = 86_400_000;
/** An open candidate that no writer took in this time closes as expired. */
const OPEN_CANDIDATE_DAYS = 7;
/** How long a work record and its evidence stay. */
const WORK_DAYS = 7;
/** One day longer than the work it marks, so an assessed work is not assessed again. */
const ASSESSED_DAYS = 8;
const SHAPE_DAYS = 30;
const CANDIDATE_DAYS = 90;
/** One row for each day. */
const FUNNEL_DAYS = 32;
const MAXIMUM_WORKS = 128;
const MAXIMUM_EVIDENCE = 64;
const MAXIMUM_SHAPES = 2048;
const MAXIMUM_ASSESSED = 1024;
const MAXIMUM_CANDIDATES = 1024;
const MAXIMUM_GENERATED = 1024;
const OPEN_STATES = new Set<PracticeCandidateState>([
  "assessed",
  "unresolved",
  "drafted",
  "reviewed_accepted",
]);
/** The states of a candidate whose draft became a skill. */
const WRITTEN_STATES = new Set<PracticeCandidateState>([
  "materialized",
  "published",
  "exposed",
  "used",
  "retired",
]);

function closeCandidate(
  state: PracticeState,
  candidate: PracticeCandidate,
  now: Date,
  reason: "assessment_expired" | "private_draft",
): void {
  candidate.state = "reviewed_rejected";
  candidate.reason = reason;
  // Nothing reads a closed draft, and one that today's check refuses would fail a later write.
  candidate.draft = null;
  practiceFunnel(state, now, "accepted", reason);
}

/**
 * Closes a candidate whose stored draft the private-text check of now refuses, and says whether it
 * did. The draft passed the check of its day; kept, it would fail every write that changes the
 * candidate, and that write holds everything else the cycle did.
 */
export function closePrivateDraft(
  state: PracticeState,
  candidate: PracticeCandidate,
  now: Date,
): boolean {
  if (!candidate.draft || sanitizePracticeText(candidate.draft) === candidate.draft) return false;
  closeCandidate(state, candidate, now, "private_draft");
  return true;
}

/**
 * Closes what may no longer stay open, then drops the records past their age or count. A write says
 * which candidates the stored file already holds: their drafts passed a check when they were
 * written, and the start of each cycle checks them all against the check of now.
 */
export function compactPracticeState(
  state: PracticeState,
  now: Date,
  isStored: (candidate: PracticeCandidate) => boolean = () => false,
): void {
  const age = (at: string) => now.getTime() - Date.parse(at);
  for (const candidate of state.candidates) {
    // The skill holds the text now, and the record still changes as the skill is used.
    if (WRITTEN_STATES.has(candidate.state)) candidate.draft = null;
    if (!OPEN_STATES.has(candidate.state)) continue;
    if (age(candidate.observedAt) >= OPEN_CANDIDATE_DAYS * DAY && !candidate.commit)
      closeCandidate(state, candidate, now, "assessment_expired");
    else if (!isStored(candidate)) closePrivateDraft(state, candidate, now);
  }
  const retained = new Set(
    state.candidates
      .filter((c) => c.state !== "reviewed_rejected" && !WRITTEN_STATES.has(c.state))
      .flatMap((c) => c.workDigests),
  );
  state.works = state.works
    .filter(
      (w) =>
        age(w.observedAt) < WORK_DAYS * DAY &&
        (!state.assessed.some((a) => a.workDigest === w.workDigest) || retained.has(w.workDigest)),
    )
    .slice(-MAXIMUM_WORKS);
  state.evidence = state.evidence
    .filter((e) => retained.has(e.work.workDigest) && age(e.work.observedAt) < WORK_DAYS * DAY)
    .slice(-MAXIMUM_EVIDENCE);
  state.shapes = state.shapes
    .filter((s) => age(s.observedAt) < SHAPE_DAYS * DAY)
    .slice(-MAXIMUM_SHAPES);
  state.assessed = state.assessed
    .filter((a) => age(a.at) < ASSESSED_DAYS * DAY)
    .slice(-MAXIMUM_ASSESSED);
  state.candidates = state.candidates
    .filter(
      (c) =>
        age(c.observedAt) < CANDIDATE_DAYS * DAY ||
        retained.has(c.workDigests[0]!) ||
        state.generated.some((g) => g.candidateId === c.candidateId),
    )
    .slice(-MAXIMUM_CANDIDATES);
  state.funnel = state.funnel
    .filter((row) => age(`${row.day}T00:00:00Z`) < FUNNEL_DAYS * DAY)
    .slice(-FUNNEL_DAYS);
  if (state.generated.length > MAXIMUM_GENERATED)
    throw new Error("Practice skill registry is full.");
}
