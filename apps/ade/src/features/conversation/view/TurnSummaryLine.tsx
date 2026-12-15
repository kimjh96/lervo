import type { TurnSummary } from "@lervo/session-host-contract";
import { type ReactNode, useEffect } from "react";
import { FormattedMessage, FormattedNumber, type MessageDescriptor } from "react-intl";
import { DisclosureCaret, LineButton, MiddleTruncate, Presence } from "@lervo/ui";

import { elapsedOf } from "../model/elapsed";
import styles from "./TurnSummaryLine.module.css";
import { type TurnWindow, useTurnSummary } from "./TurnSummariesProvider";

/**
 * How long the turn took, which the conversation tells from its own items, so it shows whether or
 * not the core summarizes the turn. A turn the core summarizes always tells it, `0s` under a
 * second, so its line stands from the first frame and the core's answer only joins it in place.
 * Without the core, a turn under a second has nothing to tell and no line.
 */
function took(elapsedMs: number, summarizes: boolean): ReactNode[] {
  if (!summarizes && elapsedMs < 1000) return [];
  return [
    <FormattedMessage key="took" id="conversation.turn.took" values={elapsedOf(elapsedMs)} />,
  ];
}

/** What the core recorded beyond the usual, so an ordinary turn reads as its time alone. */
function facts(summary: TurnSummary): ReactNode[] {
  const shown: ReactNode[] = [];
  const { given, searched, cited, outcome } = summary;
  if (searched.documents > 0)
    shown.push(
      <FormattedMessage
        key="searched"
        id="conversation.turn.searched"
        values={{ count: searched.documents }}
      />,
    );
  if (given.documents > 0)
    shown.push(
      <FormattedMessage
        key="given"
        id="conversation.turn.given"
        values={{ count: given.documents }}
      />,
    );
  if (cited > 0)
    shown.push(
      <FormattedMessage key="cited" id="conversation.turn.cited" values={{ count: cited }} />,
    );
  // A change Lervo did not observe is not "no change", so it says so instead of staying quiet.
  if (outcome.repositoryObservation === "unobserved")
    shown.push(<FormattedMessage key="unobserved" id="conversation.turn.unobserved" />);
  else if ((outcome.changedPaths ?? 0) > 0)
    shown.push(
      <FormattedMessage
        key="files"
        id="conversation.turn.files"
        values={{ count: outcome.changedPaths }}
      />,
    );
  else if (outcome.repositoryChanged)
    shown.push(<FormattedMessage key="changed" id="conversation.turn.changed" />);
  if (updated(summary))
    shown.push(<FormattedMessage key="workstream" id="conversation.turn.workstream" />);
  if (outcome.completion === "blocked")
    shown.push(
      <span key="blocked" className={styles.attention}>
        <FormattedMessage id="conversation.turn.blocked" />
      </span>,
    );
  else if (outcome.ending !== undefined)
    shown.push(<FormattedMessage key="unchecked" id="conversation.turn.unchecked" />);
  return shown;
}

const updated = (summary: TurnSummary) =>
  summary.outcome.workstreamRevision !== undefined &&
  summary.given.workstreamRevision !== undefined &&
  summary.outcome.workstreamRevision > summary.given.workstreamRevision;

function Row(props: { label: ReactNode; children: ReactNode }) {
  return (
    <>
      <dt className={styles.label}>{props.label}</dt>
      <dd className={styles.value}>{props.children}</dd>
    </>
  );
}

const compact = (value: number) => (
  <FormattedNumber value={value} notation="compact" maximumFractionDigits={1} />
);

/** How the turn's completion check reads in the card. */
const completionMessages = {
  blocked: { id: "conversation.turn.card.blocked" },
  unchecked: { id: "conversation.turn.card.unchecked" },
} as const satisfies Record<string, MessageDescriptor>;

/** A card part with its rows; a part with no row is left out. */
type CardRow = readonly [label: MessageDescriptor, value: ReactNode];

/**
 * How many owner rules Lervo prepared for the turn, and of how many when some did not fit: never
 * that the agent applied them, which Lervo cannot observe. A turn without rules has no row.
 */
function ownerRulesRow(rules: TurnSummary["given"]["ownerRules"]): CardRow | false {
  if (rules === undefined || rules.prepared + rules.omitted === 0) return false;
  return [
    { id: "conversation.turn.card.rules" },
    rules.omitted === 0 ? (
      <FormattedMessage
        key="rules"
        id="conversation.turn.card.rulesPrepared"
        values={{ prepared: rules.prepared }}
      />
    ) : (
      <FormattedMessage
        key="rules"
        id="conversation.turn.card.rulesCut"
        values={{ prepared: rules.prepared, total: rules.prepared + rules.omitted }}
      />
    ),
  ];
}

/**
 * The turn's file changes, when it made any: a change the core did not observe says so, because
 * the core's `repositoryChanged: false` then does not mean unchanged.
 */
function filesRow(outcome: TurnSummary["outcome"]): CardRow | false {
  if (outcome.repositoryObservation === "unobserved")
    return [
      { id: "conversation.turn.card.files" },
      <FormattedMessage key="files" id="conversation.turn.card.filesUnobserved" />,
    ];
  if (!outcome.repositoryChanged) return false;
  return [
    { id: "conversation.turn.card.files" },
    <FormattedMessage
      key="files"
      id="conversation.turn.card.filesChanged"
      values={{
        count: outcome.changedPaths ?? 0,
        known: outcome.changedPaths === undefined ? "no" : "yes",
      }}
    />,
  ];
}

function Section(props: { heading: MessageDescriptor; rows: readonly CardRow[] }) {
  if (props.rows.length === 0) return null;
  return (
    <section className={styles.section}>
      <h4 className={styles.heading}>
        <FormattedMessage {...props.heading} />
      </h4>
      <dl className={styles.rows}>
        {props.rows.map(([label, value]) => (
          <Row key={String(label.id)} label={<FormattedMessage {...label} />}>
            {value}
          </Row>
        ))}
      </dl>
    </section>
  );
}

/**
 * What the core recorded about the turn, in up to four parts. Only rows with something to say
 * show: no document, no change, and a passed completion check are the usual and stay out. A
 * change the core did not observe is not the usual and shows as such.
 */
function Card({ summary }: { summary: TurnSummary }) {
  const { given, searched, cited, outcome, usage } = summary;
  const rows = (...entries: (CardRow | false)[]) =>
    entries.filter((entry): entry is CardRow => entry !== false);
  return (
    <div className={styles.card}>
      <Section
        heading={{ id: "conversation.turn.card.given" }}
        rows={rows(
          given.documents > 0 && [
            { id: "conversation.turn.card.documents" },
            <FormattedMessage
              key="documents"
              id="conversation.turn.card.count"
              values={{ count: given.documents }}
            />,
          ],
          given.workstreamRevision !== undefined && [
            { id: "conversation.turn.card.workstream" },
            <FormattedMessage
              key="workstream"
              id="conversation.turn.card.revision"
              values={{ revision: given.workstreamRevision }}
            />,
          ],
          ownerRulesRow(given.ownerRules),
        )}
      />
      <Section
        heading={{ id: "conversation.turn.card.used" }}
        rows={rows(
          searched.documents > 0 && [
            { id: "conversation.turn.card.found" },
            <>
              <FormattedMessage
                id="conversation.turn.card.count"
                values={{ count: searched.documents }}
              />
              {searched.paths.map((path) => (
                <MiddleTruncate key={path} text={path} className={styles.path} />
              ))}
            </>,
          ],
          cited > 0 && [
            { id: "conversation.turn.card.cited" },
            <FormattedMessage
              key="cited"
              id="conversation.turn.card.count"
              values={{ count: cited }}
            />,
          ],
        )}
      />
      <Section
        heading={{ id: "conversation.turn.card.outcome" }}
        rows={rows(
          filesRow(outcome),
          updated(summary) && [
            { id: "conversation.turn.card.workstream" },
            <FormattedMessage
              key="updated"
              id="conversation.turn.card.updated"
              values={{ revision: outcome.workstreamRevision }}
            />,
          ],
          outcome.completion !== "allowed" && [
            { id: "conversation.turn.card.completion" },
            <FormattedMessage
              key="completion"
              {...(outcome.completion === "blocked"
                ? completionMessages.blocked
                : completionMessages.unchecked)}
            />,
          ],
        )}
      />
      {/* motion: Disclosure: tool activity, details */}
      {usage === undefined ? null : (
        <section className={styles.section}>
          <h4 className={styles.heading}>
            <FormattedMessage id="conversation.turn.card.usage" />
          </h4>
          <p className={styles.usage}>
            <FormattedMessage
              id="conversation.turn.card.tokens"
              values={{
                input: compact(usage.inputTokens),
                cached: compact(usage.cachedInputTokens),
                output: compact(usage.outputTokens),
                hasCost: usage.costUsd === undefined ? "no" : "yes",
                cost: (
                  <FormattedNumber
                    value={usage.costUsd ?? 0}
                    style="currency"
                    currency="USD"
                    maximumFractionDigits={2}
                  />
                ),
              }}
            />
          </p>
        </section>
      )}
    </div>
  );
}

/** The line's facts, apart by a middle dot. */
function Facts(props: { shown: readonly ReactNode[] }) {
  return (
    <span className={styles.facts}>
      {props.shown.map((fact) => (
        <span key={(fact as { key: string }).key} className={styles.fact}>
          {fact}
        </span>
      ))}
    </span>
  );
}

/** The line with the core's summary, which opens to its card. */
function SummaryLine(props: {
  summary: TurnSummary;
  took: readonly ReactNode[];
  opened: boolean;
  toggle: () => void;
}) {
  const shown = [...props.took, ...facts(props.summary)];
  return (
    <div className={styles.summary} data-turn-line="">
      <LineButton room="hover" width="line" expanded={props.opened} onClick={props.toggle}>
        <span className={styles.line}>
          <span className={styles.caret}>
            <DisclosureCaret open={props.opened} closed="end" />
          </span>
          {/* motion: A message arrives live */}
          <Facts shown={shown} />
        </span>
      </LineButton>
      {/* The card opens its space and fades in, and closes it as it fades out; a card open in
          loaded history shows at once (ADE motion, "Disclosure"). */}
      <Presence dwell={false} enterOnMount={false}>
        {props.opened ? <Card summary={props.summary} /> : null}
      </Presence>
    </div>
  );
}

/**
 * The quiet line at a turn's end: how long the turn took, then what Lervo gave, what the agent
 * used, and what changed, from the core's records, read once the turn is over (approved mockup 3,
 * "The Lervo turn summary"). Its height is settled when its row mounts, from what the conversation
 * itself knows: a turn the core summarizes always has its line with the time, and the core's
 * answer, its facts, none, or a failure's code, joins that one line in place, never wrapping. The
 * core answers each line after its row mounts, up to minutes later on a busy core (r24: 50 to
 * 514 s), so an answer that reserved, gave back, or wrapped a line changed a row below a reader
 * scrolling through history, and the list could keep their place only by writing their scroll
 * (headless layout check: a held row 5 of 1,322 steps off with a late `null`; pli_4bf6ab12). Its
 * card opens and closes like a disclosure.
 */
export function TurnSummaryLine(props: {
  turn: string;
  window: TurnWindow;
  /** How long the turn took, from its message to its last item. */
  elapsedMs: number;
}) {
  const { summarizes, entry, opened, load, toggle } = useTurnSummary(props.turn);
  const { startedAtMs, endedAtMs } = props.window;
  useEffect(() => {
    load(endedAtMs === undefined ? { startedAtMs } : { startedAtMs, endedAtMs });
  }, [load, startedAtMs, endedAtMs]);
  const time = took(props.elapsedMs, summarizes);
  const summary = entry?.state === "ready" ? entry.summary : null;
  // A summary the core could not read says so quietly, after the time.
  const failed =
    entry?.state === "failed"
      ? [
          <FormattedMessage
            key="failed"
            id="conversation.turn.summaryFailed"
            values={{ code: entry.code }}
          />,
        ]
      : [];
  const plain = [...time, ...failed];
  const content =
    summary !== null ? (
      <SummaryLine summary={summary} took={time} opened={opened} toggle={toggle} />
    ) : plain.length > 0 ? (
      // The line without its press target: nothing to open, but the caret's place is kept.
      <p className={styles.plain} data-turn-line="">
        <Facts shown={plain} />
      </p>
    ) : null;
  return (
    // A line that shows when its row mounts shows at once, and the core's facts joining it change
    // it in place (ADE motion, principle 8).
    <Presence enterOnMount={false} dwell={false} contentKey="line">
      {content}
    </Presence>
  );
}
