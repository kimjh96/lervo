// What the status line above the reply card says (Lervo ADE rooms, "The working line"; owner,
// 2026-12-06): the marks of who is on it, then one sentence of clauses. Each clause has a key that
// stays while its words change, so the line changes only the clause that changed.
import type { BackgroundLine } from "./background-line";
import type { LineAgent } from "./working-line";

/** The ring around the marks: someone works, only background work runs, or someone waits. */
export type LineTone = "working" | "background" | "attention";

/** What a part of the sentence is about, which sets how it reads. */
export type ClauseKind = "needs" | "retry" | "work" | "background" | "paused";

/** One part of one form of the sentence. */
export interface SentencePart {
  readonly key: string;
  readonly kind: ClauseKind;
  readonly text: string;
}

/** Everything the line shows: whose marks, the ring around them, and the sentence's forms. */
export interface LineContent {
  /** The agents whose marks show, every one of them: the line shows no count (owner, 2026-12-06). */
  readonly marks: readonly string[];
  readonly tone: LineTone | null;
  /** No agent has a mark to show, such as while the workspace is created: the working dot. */
  readonly dot: boolean;
  /** The sentence, fullest first: the line shows the first that fits. */
  readonly forms: readonly (readonly SentencePart[])[];
  /** Whether pressing the line opens more than it says: two agents or more, or background work. */
  readonly opens: boolean;
}

/** The words the line is made of, in the reader's language. */
export interface LineWords {
  /** Names joined into one list, such as "Yuna, Haru, and Sena". */
  readonly list: (names: readonly string[]) => string;
  /** The names past those a list shows, such as "2 more". */
  readonly more: (count: number) => string;
  /** Who and what, such as "Yuna · Thinking". */
  readonly clause: (names: string, state: string) => string;
  readonly needsYou: (count: number) => string;
  readonly needCount: (count: number) => string;
  readonly working: string;
  readonly workingCount: (count: number) => string;
  readonly retrying: string;
  readonly inBackground: string;
  readonly backgroundCount: (count: number) => string;
}

/** The pause where no work runs: its words, and its short form where those do not fit. */
export interface LinePause {
  readonly full: string;
  readonly short: string;
}

/** What shortens first: the background part, then who works, who needs the owner, and retries. */
const SHORTENS: readonly ClauseKind[] = ["background", "work", "needs", "retry"];

interface Clause {
  readonly key: string;
  readonly kind: ClauseKind;
  readonly full: string;
  readonly short: string;
}

/**
 * The line's content, or null when it has nothing to say. One working agent alone reads as its
 * activity, since its mark says who. Anyone else on the line names everyone, each part in a fixed
 * order: who needs the owner, who retries, who works, and whose work runs in the background. Two
 * or more at work read as their names and "Working", never each one's activity.
 */
export function lineContentOf(
  agents: readonly LineAgent[],
  background: BackgroundLine | null,
  pause: LinePause | null,
  words: LineWords,
): LineContent | null {
  const named = agents.filter((agent) => agent.name !== null);
  const lead = agents.find((agent) => agent.lead);
  const left = background?.agents ?? [];
  if (named.length === 0 && left.length === 0) {
    if (lead !== undefined)
      return single(lead.activity, lead.needsYou ? "needs" : "work", [], true);
    if (pause === null) return null;
    const forms = [[{ key: "paused", kind: "paused" as const, text: pause.full }]];
    // Where the whole sentence does not fit, the short one keeps what the owner can do.
    if (pause.short !== pause.full)
      forms.push([{ key: "paused", kind: "paused", text: pause.short }]);
    return { marks: [], tone: null, dot: false, forms, opens: false };
  }
  const needs = named.filter((agent) => agent.needsYou);
  const retries = named.filter((agent) => !agent.needsYou && agent.retrying);
  const works = named.filter((agent) => !agent.needsYou && !agent.retrying);
  const marks = [
    ...named.map((agent) => agent.agentId),
    ...left.map((agent) => agent.agentId).filter((id) => !named.some((a) => a.agentId === id)),
  ];
  const tone: LineTone =
    works.length + retries.length > 0 ? "working" : needs.length > 0 ? "attention" : "background";
  if (works.length + retries.length === 1 && needs.length === 0 && left.length === 0) {
    const only = works[0] ?? retries[0];
    if (only !== undefined) return single(only.activity, "work", marks, false);
  }
  const names = (list: readonly string[], most: number): string =>
    words.list(
      list.length <= most ? list : [...list.slice(0, most - 1), words.more(list.length - most + 1)],
    );
  const nameOf = (agent: LineAgent) => agent.name ?? "";
  const clauses: Clause[] = [];
  const [needer] = needs;
  if (needer !== undefined) {
    const state = words.needsYou(needs.length);
    clauses.push({
      key: "needs",
      kind: "needs",
      full: words.clause(names(needs.map(nameOf), 3), state),
      short:
        needs.length === 1 ? words.clause(nameOf(needer), state) : words.needCount(needs.length),
    });
  }
  for (const agent of retries)
    clauses.push({
      key: `retry:${agent.agentId}`,
      kind: "retry",
      full: words.clause(nameOf(agent), agent.activity),
      short: words.clause(nameOf(agent), words.retrying),
    });
  const [worker] = works;
  if (worker !== undefined && works.length === 1) {
    const text = words.clause(nameOf(worker), worker.activity);
    clauses.push({ key: "work", kind: "work", full: text, short: text });
  } else if (works.length > 1)
    clauses.push({
      key: "work",
      kind: "work",
      full: words.clause(names(works.map(nameOf), 3), words.working),
      short: words.workingCount(works.length),
    });
  const [leaver] = left;
  if (leaver !== undefined)
    clauses.push({
      key: "background",
      kind: "background",
      full: words.clause(
        names(
          left.map((agent) => agent.name),
          2,
        ),
        words.inBackground,
      ),
      short:
        left.length === 1
          ? words.clause(leaver.name, words.inBackground)
          : words.backgroundCount(left.length),
    });
  const short = new Set<ClauseKind>();
  const formOf = () =>
    clauses.map((clause) => ({
      key: clause.key,
      kind: clause.kind,
      text: short.has(clause.kind) ? clause.short : clause.full,
    }));
  const forms: SentencePart[][] = [formOf()];
  for (const kind of SHORTENS) {
    if (!clauses.some((clause) => clause.kind === kind && clause.short !== clause.full)) continue;
    short.add(kind);
    forms.push(formOf());
  }
  return { marks, tone, dot: false, forms, opens: marks.length > 1 || left.length > 0 };
}

function single(
  text: string,
  kind: ClauseKind,
  marks: readonly string[],
  dot: boolean,
): LineContent {
  return {
    marks,
    tone: kind === "needs" ? "attention" : "working",
    dot,
    forms: [[{ key: "work", kind, text }]],
    opens: false,
  };
}

/** The words a form says, which name it: the same words are the same content. */
export const formKey = (form: readonly SentencePart[]): string =>
  form.map((part) => `${part.key}:${part.text}`).join("|");

/** The words the whole content says, which change only when the line's words do. */
export const contentKey = (content: LineContent): string =>
  [content.marks.join(","), content.tone, content.dot, content.opens, ...content.forms.map(formKey)]
    .map(String)
    .join("||");
