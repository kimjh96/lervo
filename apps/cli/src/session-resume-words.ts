// The words of the agent's restored working state (ADR-0726 decision 0), in the conversation's
// language. The block sits right before the agent writes again, and text just before a progress
// line sets its language (ADR-0728, pli_8054b728), so it speaks the repository's
// `conversation.language`, which the owner's rule sets, never a guess from the transcript. The
// owner's rules themselves come with the session (ADR-0728); these are only the block's own words.
import type { KnowledgeSessionStartSource } from "@lervo/adapter-contract";
import type { ConversationLanguage } from "@lervo/repository-knowledge";

export type ResumeLanguage = ConversationLanguage;
export type ResumeSource = KnowledgeSessionStartSource;
export type ExchangeCause =
  | "assigned"
  | "asked"
  | "answered"
  | "returned"
  | "problem"
  | "done"
  | "handed"
  | "again"
  | "other";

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
  readonly names: (names: string) => string;
  /** The names up to the compaction are not all counted; `code` says why. */
  readonly namesMissed: (code: string) => string;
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
  /** What a change on the agent's work was, by its cause; `other` for any other cause. */
  readonly causes: Record<ExchangeCause, string>;
  readonly exchange: (from: string, cause: string, at: string, text: string) => string;
  readonly closing: string;
}

const EN: ResumeWords = {
  heading: {
    compact: "Your working state, restored after your context was compacted:",
    resume: "Your working state, restored as you resume this session:",
    startup: "Your working state, restored for this new session:",
    clear: "Your working state, restored for this new session:",
    fork: "Your working state, restored for this new session, which goes on with your earlier session's context:",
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
  names: (names) =>
    `Names you used before the compaction, latest first, as Lervo counted them; the summary may lack some: ${names}`,
  namesMissed: (code) =>
    `${code}: Lervo could not count the names you used up to this compaction. Look in this session's transcript for one the summary lacks.`,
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
  causes: {
    assigned: "gave this work",
    asked: "asked",
    answered: "answered",
    returned: "sent it back",
    problem: "found a problem",
    done: "gave the result",
    handed: "handed it over",
    again: "asked again",
    other: "changed it",
  },
  exchange: (from, cause, at, text) => `  - ${from} ${cause} (${at}): ${text}`,
  closing:
    "This is your own work. Continue from here without waiting to be told, unless a newer message says otherwise.",
};

const KO: ResumeWords = {
  heading: {
    compact: "되살린 작업 상태입니다. 컨텍스트가 압축된 뒤입니다:",
    resume: "되살린 작업 상태입니다. 이 세션을 다시 열었습니다:",
    startup: "되살린 작업 상태입니다. 새 세션입니다:",
    clear: "되살린 작업 상태입니다. 새 세션입니다:",
    fork: "되살린 작업 상태입니다. 이전 세션의 컨텍스트를 이어받은 새 세션입니다:",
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
  names: (names) =>
    `압축 전에 쓴 이름, 최근 것부터입니다. Lervo가 셌고, 요약에 빠진 것이 있을 수 있습니다: ${names}`,
  namesMissed: (code) =>
    `${code}: 이 압축까지 쓴 이름을 Lervo가 다 세지 못했습니다. 요약에 없는 이름은 이 세션의 대화 기록에서 찾으십시오.`,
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
  causes: {
    assigned: "일을 맡김",
    asked: "물음",
    answered: "답함",
    returned: "돌려보냄",
    problem: "문제를 찾음",
    done: "결과를 줌",
    handed: "넘김",
    again: "다시 요청함",
    other: "바꿈",
  },
  exchange: (from, cause, at, text) => `  - ${from}: ${cause} (${at}): ${text}`,
  closing:
    "직접 하던 일입니다. 시키지 않아도 여기서 이어 가십시오. 더 새 메시지가 다르게 말하면 그 말을 따르십시오.",
};

export const RESUME_WORDS: Record<ResumeLanguage, ResumeWords> = { en: EN, ko: KO };
