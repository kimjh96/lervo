// The words of the agent's restored working state (ADR-0726 decision 0), in the conversation's
// language. The block sits right before the agent writes again, and text just before a progress
// line sets its language (ADR-0728, pli_8054b728), so the block speaks the conversation's
// language rather than Lervo's. The owner's rules themselves come with the session (ADR-0728);
// these are only the block's own words, chosen from a fixed table with no AI call.

export type ResumeLanguage = "en" | "ko";
export type ResumeSource = "startup" | "resume" | "clear" | "compact";

export interface ResumeWords {
  readonly heading: Record<ResumeSource, string>;
  readonly when: {
    readonly previous: (session: string) => string;
    readonly compacted: string;
    readonly turnEnd: string;
  };
  readonly doing: (when: string, at: string) => string;
  readonly said: (text: string) => string;
  readonly ran: (commands: string) => string;
  readonly status: Record<"running" | "succeeded" | "failed", string>;
  readonly background: (commands: string) => string;
  readonly records: (records: string) => string;
  readonly plan: (revision: number, state: string, title: string) => string;
  readonly current: string;
  readonly stale: (reasons: string) => string;
  readonly commitsSince: (count: number) => string;
  readonly headUnknown: string;
  readonly workChanged: (count: number) => string;
  readonly objective: (text: string) => string;
  readonly next: (index: number, text: string) => string;
  readonly blocker: (text: string) => string;
  readonly decision: (text: string) => string;
  readonly others: string;
  readonly other: (session: string, at: string, said: string, records: string) => string;
  readonly nothingYet: string;
  readonly more: (count: number) => string;
  readonly closing: string;
}

const EN: ResumeWords = {
  heading: {
    compact: "Your working state, restored after your context was compacted:",
    resume: "Your working state, restored as you resume this session:",
    startup: "Your working state, restored for this new session:",
    clear: "Your working state, restored for this new session:",
  },
  when: {
    previous: (session) => `in your previous session ${session}`,
    compacted: "just before your context was compacted",
    turnEnd: "at the end of your last turn",
  },
  doing: (when, at) => `What you were doing (${when}, ${at}):`,
  said: (text) => `- You last said: ${text}`,
  ran: (commands) => `- You last ran: ${commands}`,
  status: { running: "running", succeeded: "succeeded", failed: "failed" },
  background: (commands) =>
    `- You started in the background, and may still be waiting on: ${commands}. Check whether each still runs.`,
  records: (records) => `- The work records you were on: ${records}`,
  plan: (revision, state, title) =>
    `Your plan (workstream revision ${revision}, ${state}): ${title}`,
  current: "current",
  stale: (reasons) => `stale: ${reasons}`,
  commitsSince: (count) => `${count} commits since it was written`,
  headUnknown: "its head could not be compared with yours",
  workChanged: (count) => `${count} of your work records changed since`,
  objective: (text) => `- Your objective: ${text}`,
  next: (index, text) => `- Your next step ${index}: ${text}`,
  blocker: (text) => `- What blocks you: ${text}`,
  decision: (text) => `- A decision you are waiting on: ${text}`,
  others: "You are also working in other sessions right now; do not repeat their steps:",
  other: (session, at, said, records) =>
    `- Session ${session} (${at}): you last said ${said}${records === "" ? "" : `; on ${records}`}`,
  nothingYet: "nothing yet",
  more: (count) => `(${count} more not shown)`,
  closing:
    "This is your own work. Continue from here without waiting to be told, unless a newer message says otherwise.",
};

const KO: ResumeWords = {
  heading: {
    compact: "되살린 작업 상태입니다. 컨텍스트가 압축된 뒤입니다:",
    resume: "되살린 작업 상태입니다. 이 세션을 다시 열었습니다:",
    startup: "되살린 작업 상태입니다. 새 세션입니다:",
    clear: "되살린 작업 상태입니다. 새 세션입니다:",
  },
  when: {
    previous: (session) => `이전 세션 ${session}`,
    compacted: "컨텍스트가 압축되기 직전",
    turnEnd: "지난 턴이 끝날 때",
  },
  doing: (when, at) => `하던 일 (${when}, ${at}):`,
  said: (text) => `- 마지막으로 한 말: ${text}`,
  ran: (commands) => `- 마지막으로 실행한 명령: ${commands}`,
  status: { running: "실행 중", succeeded: "성공", failed: "실패" },
  background: (commands) =>
    `- 백그라운드로 시작해 아직 기다리고 있을 수 있는 명령: ${commands}. 각각 아직 도는지 확인하십시오.`,
  records: (records) => `- 다루던 일 기록: ${records}`,
  plan: (revision, state, title) => `계획 (workstream 판 ${revision}, ${state}): ${title}`,
  current: "최신",
  stale: (reasons) => `낡음: ${reasons}`,
  commitsSince: (count) => `작성한 뒤 커밋 ${count}개`,
  headUnknown: "기준 커밋을 지금 커밋과 비교하지 못함",
  workChanged: (count) => `그 뒤 바뀐 일 기록 ${count}건`,
  objective: (text) => `- 목표: ${text}`,
  next: (index, text) => `- 다음 단계 ${index}: ${text}`,
  blocker: (text) => `- 막힌 점: ${text}`,
  decision: (text) => `- 기다리는 결정: ${text}`,
  others: "지금 다른 세션에서도 일하고 있습니다. 그 단계를 되풀이하지 마십시오:",
  other: (session, at, said, records) =>
    `- 세션 ${session} (${at}): 마지막으로 한 말 ${said}${records === "" ? "" : `; 다루는 일 ${records}`}`,
  nothingYet: "아직 없음",
  more: (count) => `(나머지 ${count}줄은 생략)`,
  closing:
    "직접 하던 일입니다. 시키지 않아도 여기서 이어 가십시오. 더 새 메시지가 다르게 말하면 그 말을 따르십시오.",
};

export const RESUME_WORDS: Record<ResumeLanguage, ResumeWords> = { en: EN, ko: KO };

/** Hangul letters at least this share of the letters make a message Korean. */
const KOREAN_SHARE = 0.3;
/**
 * Or at least this many Hangul letters, about one short sentence. English messages hold none,
 * while a Korean message in this room carries English framing ("[Lervo room] From …"), names,
 * and identifiers such as `pli_…` that can outnumber its Hangul.
 */
const KOREAN_LETTERS = 10;

/** The language a message is written in: Korean by its Hangul letters, else English. */
export function messageLanguage(text: string): ResumeLanguage {
  const hangul = text.match(/[가-힣ㄱ-ㆎ]/gu)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/gu)?.length ?? 0;
  return hangul >= KOREAN_LETTERS || (hangul > 0 && hangul / (hangul + latin) >= KOREAN_SHARE)
    ? "ko"
    : "en";
}
