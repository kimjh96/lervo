// What the status line above the reply card says (Lervo ADE rooms, "The working line"; owner,
// 2026-12-06 and 2026-12-07): one dot that says the line's state, then one sentence of clauses. Each
// clause has a key that stays while its words change, so the line changes only the clause that
// changed.
import type { BackgroundLine } from "./background-line";
import type { LineAgent } from "./working-line";

/**
 * The dot's state: someone works, only background work runs, or someone, or a stopped loop, waits
 * on the owner.
 */
export type LineTone = "working" | "background" | "attention";

/** What a part of the sentence is about, which sets how it reads. */
export type ClauseKind = "needs" | "retry" | "work" | "background" | "paused";

/** One part of one form of the sentence. */
export interface SentencePart {
  readonly key: string;
  readonly kind: ClauseKind;
  readonly text: string;
}

/** Everything the line shows: the dot's state and the sentence's forms. */
export interface LineContent {
  readonly tone: LineTone;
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
 * The line's content, or null when it has nothing to say. It names everyone on it, each part in a
 * fixed order: who needs the owner, who retries, who works, and whose work runs in the background.
 * One agent at work reads as its name and activity; two or more read as their names and "Working",
 * never each one's activity. Only the lead with no name yet, as while the workspace is created,
 * reads as its activity alone.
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
    if (lead !== undefined) {
      const kind = lead.needsYou ? "needs" : "work";
      return {
        tone: lead.needsYou ? "attention" : "working",
        forms: [[{ key: "work", kind, text: lead.activity }]],
        opens: false,
      };
    }
    if (pause === null) return null;
    const forms = [[{ key: "paused", kind: "paused" as const, text: pause.full }]];
    // Where the whole sentence does not fit, the short one keeps what the owner can do.
    if (pause.short !== pause.full)
      forms.push([{ key: "paused", kind: "paused", text: pause.short }]);
    // A stopped loop waits on the owner's reply, so the dot is still and amber.
    return { tone: "attention", forms, opens: false };
  }
  const needs = named.filter((agent) => agent.needsYou);
  const retries = named.filter((agent) => !agent.needsYou && agent.retrying);
  const works = named.filter((agent) => !agent.needsYou && !agent.retrying);
  const tone: LineTone =
    works.length + retries.length > 0 ? "working" : needs.length > 0 ? "attention" : "background";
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
  return { tone, forms, opens: named.length > 1 || left.length > 0 };
}

/** Whether the line says only that a loop stopped, with no one on it. */
export const pausedOnly = (content: LineContent): boolean =>
  content.forms[0]?.every((part) => part.kind === "paused") === true;

/** The words a form says, which name it: the same words are the same content. */
export const formKey = (form: readonly SentencePart[]): string =>
  form.map((part) => `${part.key}:${part.text}`).join("|");

/** The words the whole content says, which change only when the line's words do. */
export const contentKey = (content: LineContent): string =>
  [content.tone, content.opens, ...content.forms.map(formKey)].map(String).join("||");
