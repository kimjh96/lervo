import type { RepositoryHealthProjectionV1 } from "@lervo/application-contract";
import { cutDiagnosticText } from "@lervo/event-contract";

export const MAXIMUM_HEALTH_SECTION_BYTES = 520;
/** A shortened excerpt line below this many bytes would hold little more than its own label. */
const MINIMUM_SHORTENED_LINE_BYTES = 80;

function singleLine(value: string): string {
  return value.replace(/[\r\n\u0000-\u001f\u007f]/gu, " ");
}

/**
 * Whole lines survive the cap; no recommendation or inspect command is cut in half. Only what a
 * failed command printed is shortened to the room left, because its start still tells the cause.
 * A line with a brief form uses it when the whole line does not fit.
 */
function capped(
  whole: string[],
  excerpts: ReadonlySet<string>,
  brief: ReadonlyMap<string, string>,
  age: string,
): string {
  const kept: string[] = [];
  for (const candidate of whole) {
    const remaining = whole.length - kept.length - 1;
    const tail =
      remaining > 0
        ? `\nLervo health: omitted ${remaining}; lervo application attention --json.`
        : "";
    const room = MAXIMUM_HEALTH_SECTION_BYTES - Buffer.byteLength([...kept, ""].join("\n") + tail);
    const line =
      Buffer.byteLength(candidate) <= room ? candidate : (brief.get(candidate) ?? candidate);
    const fits = Buffer.byteLength(line) <= room;
    if (!fits && !(excerpts.has(line) && room >= MINIMUM_SHORTENED_LINE_BYTES)) break;
    kept.push(fits ? line : cutDiagnosticText(line, room));
  }
  const omitted = whole.length - kept.length;
  if (omitted > 0)
    kept.push(
      `Lervo health: omitted ${omitted}; lervo application attention --json.${kept.length === 0 ? ` [projection age ${age}]` : ""}`,
    );
  return kept.join("\n");
}

function duration(milliseconds: number | null): string {
  if (milliseconds === null) return "unknown";
  const minutes = Math.floor(milliseconds / 60_000);
  if (minutes < 120) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/**
 * ADR-0716 section 6: the freshness line names what waits and, when the stage stalled, the cause
 * and the next command. It never asks the owner to act.
 */
function freshnessLine(
  v: NonNullable<RepositoryHealthProjectionV1["measures"]["freshness"]["value"]>,
): string {
  const queue = v.suspicionQueue ?? null;
  const parts = [
    `${v.cycleStale ?? "unknown"} freshness findings`,
    ...((queue?.unchecked ?? 0) > 0 ? [`${queue!.unchecked} changes unchecked`] : []),
    ...(queue?.unchecked === null ? ["it is unknown how many changes are unchecked"] : []),
    ...((queue?.residentUnchecked ?? 0) > 0
      ? [`${queue!.residentUnchecked} of them ranges the resident could not check`]
      : []),
    ...((queue?.droppedResident ?? 0) > 0
      ? [`${queue!.droppedResident} ranges the resident could not check were dropped`]
      : []),
    ...(queue?.droppedResident === null
      ? ["it is unknown how many dropped changes stay unchecked"]
      : []),
    ...(queue?.resident === "unchecked" ? ["the last resident check could not finish"] : []),
    ...((queue?.dropped ?? 0) > 0 ? [`${queue!.dropped} suspicion sets dropped`] : []),
    ...(queue?.dropped === null ? ["it is unknown how many suspicion sets were lost"] : []),
    ...((v.debt?.length ?? 0) > 0 ? [`${v.debt!.length} held as Lervo debt`] : []),
  ];
  const stalled =
    queue?.stalledMilliseconds == null
      ? ""
      : ` The stage has not run for ${duration(queue.stalledMilliseconds)} (resident ${queue.resident ?? "unknown"}); see lervo knowledge convergence status.`;
  return `Lervo health: ${parts.join(", ")}; freshness cycle.${stalled}`;
}

/** The current convergence stop line, or null; a prepared turn records that it carried one. */
export function convergenceStopLine(
  health: RepositoryHealthProjectionV1,
  now: Date,
): string | null {
  const measure = health.measures.convergence;
  if (measure.status !== "gap" || measure.value === null) return null;
  const v = measure.value;
  const since = v.since === null ? null : now.getTime() - Date.parse(v.since);
  return `Lervo health: knowledge stopped ${duration(since)} (${v.reason ?? v.state}); ${v.owner}; recovery: ${v.recovery}.`;
}

/**
 * ADR-0921: what the command that stopped knowledge printed, one line per stream, so that the
 * section's bound can shorten or drop an excerpt without touching the stop line above it.
 */
function failureOutputLines(health: RepositoryHealthProjectionV1): string[] {
  const output = health.measures.convergence.value?.failureOutput;
  if (output === undefined) return [];
  if (output.stderr === "" && output.stdout === "")
    return ["Lervo health: that command printed nothing."];
  return (["stderr", "stdout"] as const)
    .filter((stream) => output[stream] !== "")
    .map((stream) =>
      output[stream] === null
        ? `Lervo health: that command's ${stream} could not be read.`
        : `Lervo health: that command's ${stream} ends: ${output[stream]}`,
    );
}

/**
 * ADR-0852: the convergence stop a prepared context carried, by its start and reason, or null when
 * the context carries no stop line. Rendered at the projection's own time, as the context was.
 */
export function carriedConvergenceStop(
  health: RepositoryHealthProjectionV1 | null,
  observedAt: string,
  additionalContext: string,
): { since: string | null; reason: string | null } | null {
  const line = health === null ? null : convergenceStopLine(health, new Date(observedAt));
  const value = health?.measures.convergence.value ?? null;
  if (line === null || value === null || !additionalContext.includes(line)) return null;
  return { since: value.since, reason: value.reason };
}

type FindValue = NonNullable<RepositoryHealthProjectionV1["measures"]["find"]["value"]>;

/** What the Find line says of turns the governance check could not judge. */
const GOVERNANCE_GAP_TEXT = {
  unjudged: (turns: number) =>
    `; code_paths_unjudged: ${turns} turns, because a document layout or knowledge policy did not read`,
  untold: (turns: number) => `; ${turns} turns with changes Lervo could not read`,
};

/**
 * The governance check's gap (ADR-0852, section 5): each count with its own denominator, and its
 * unknowns apart. A projection written before the check names no canon-named turns and shows none.
 */
function governanceGap(v: FindValue): string {
  const untold = [
    v.codePathsUnknownTurnCount ? GOVERNANCE_GAP_TEXT.unjudged(v.codePathsUnknownTurnCount) : "",
    v.untoldTurnCount ? GOVERNANCE_GAP_TEXT.untold(v.untoldTurnCount) : "",
  ].join("");
  if (v.namedTurnCount === undefined || v.namedTurnCount === 0) return untold;
  const unknown = (count: number | undefined) => (count ? `, ${count} unknown` : "");
  const query = `; ${v.noQueryTurnCount ?? 0}/${v.namedTurnCount} turns changed canon-named paths without a query${unknown(v.queryUnknownTurnCount)}`;
  const selected = (v.governedTurnCount ?? 0) + (v.missedUnknownTurnCount ?? 0);
  return selected === 0
    ? `${query}${untold}`
    : `${query}; ${v.missedTurnCount ?? 0}/${v.governedTurnCount ?? 0} turns missed the canon they selected${unknown(v.missedUnknownTurnCount)}${untold}`;
}

/**
 * The unknown and partial measures on one line, grouped by why they are unknown, and the same line
 * without the reasons for a section with too little room; null when every measure is known.
 */
function unknownLines(
  measures: RepositoryHealthProjectionV1["measures"],
): { whole: string; brief: string } | null {
  const names = new Map<string, string[]>();
  for (const [name, measure] of Object.entries(measures)) {
    if (measure.status !== "unknown" && measure.coverage !== "partial") continue;
    const reason = measure.reason ?? "no reason recorded";
    names.set(reason, [...(names.get(reason) ?? []), name]);
  }
  if (names.size === 0) return null;
  const line = (list: string) =>
    `Lervo health: unknown: ${list} (lervo application attention --json).`;
  return {
    whole: line([...names].map(([reason, list]) => `${list.join(", ")}: ${reason}`).join("; ")),
    brief: line([...names.values()].flat().join(", ")),
  };
}

/**
 * Rendering is pure. A healthy repository costs no bytes. Each gap is one line naming the actor
 * that handles it; nothing is owner work (ADR-0561): held changes collapse into one Lervo debt
 * line, and only missing credentials add a notice. Unknown measures collapse into one line, and
 * raw counters stay in the attention JSON.
 */
export function formatRepositoryHealth(
  projection: RepositoryHealthProjectionV1,
  now: Date,
  currentRevision?: string,
): string {
  const m = projection.measures;
  const ageMinutes = Math.max(
    0,
    Math.floor((now.getTime() - Date.parse(projection.observedAt)) / 60_000),
  );
  const absentProjection = Object.values(m).every(
    (measure) =>
      measure.reason === "projection_missing_or_unreadable" ||
      measure.reason === "projection_invalid",
  );
  const earlier =
    currentRevision !== undefined && projection.repositoryRevision !== currentRevision;
  const age = absentProjection
    ? "unknown"
    : `${ageMinutes}m${earlier ? ", before the latest repository change" : ""}`;
  const lines: string[] = [];
  const debt = m.lervoDebt.value;
  // ADR-0561: credentials are the one notice-only exception; nothing else is owner work.
  const missing = debt?.credentials ?? [];
  if (missing.length > 0)
    lines.push(
      `Lervo health: notice, ${missing.length} credential${missing.length === 1 ? "" : "s"} missing: ${singleLine(missing[0]!.recommendation)} (${missing[0]!.inspectCommand}); Lervo continues without ${missing.length === 1 ? "it" : "them"}.`,
    );
  // ADR-0921: a failed command waits for someone to fix it, so its stop and its cause come before
  // debt that needs no action.
  const stopLine = convergenceStopLine(projection, now);
  const failureLines = stopLine === null ? [] : failureOutputLines(projection);
  if (stopLine !== null && failureLines.length > 0) lines.push(stopLine, ...failureLines);
  // The sources clear differently: Lervo retries a held effect, but a captured decision waits for an
  // agent to record or dismiss it, so the line claims no retry and points at each item's own step.
  if (debt !== null && debt.count > 0)
    lines.push(
      `Lervo health: Lervo debt (no owner action): ${debt.count} held, oldest ${duration(debt.oldestAgeMilliseconds)}${debt.topReason === null ? "" : `, top reason ${debt.topReason}`} (${debt.sources
        .slice(0, 3)
        .map((item) => `${item.source} ${item.count}`)
        .join(", ")}); what clears each: lervo application attention --json.`,
    );
  if (stopLine !== null && failureLines.length === 0) lines.push(stopLine);
  // The longest stop repeats the convergence line when one stop is current.
  if (stopLine === null && m.longestStop.status === "gap" && m.longestStop.value !== null) {
    const v = m.longestStop.value;
    const reporting =
      v.reportedAt !== null
        ? `, first shown after ${duration(v.unreportedMilliseconds)}`
        : v.unreportedMilliseconds !== null
          ? ", never shown"
          : ", reporting unknown";
    lines.push(
      `Lervo health: a knowledge stop in the last seven days lasted ${duration(v.ageMilliseconds)}${reporting}; resident.`,
    );
  }
  if (m.freshness.status === "gap" && m.freshness.value !== null)
    lines.push(freshnessLine(m.freshness.value));
  if (m.deferred.status === "gap" && m.deferred.value !== null) {
    const ages = m.deferred.value.items.map((item) => item.ageMilliseconds);
    const oldest = ages.some((value) => value === null) ? null : Math.max(0, ...(ages as number[]));
    lines.push(
      `Lervo health: ${m.deferred.value.count} documents await route classification (oldest ${duration(oldest)}); resident classifier.`,
    );
  }
  if (m.brokenLinks.status === "gap" && m.brokenLinks.value !== null) {
    const v = m.brokenLinks.value;
    const backlinks =
      m.brokenLinks.reason === "relation_web_stale"
        ? ", amendments not linked back unknown (relation_web_stale)"
        : v.missingBacklinkCount
          ? `, ${v.missingBacklinkCount} amendments not linked back`
          : "";
    const orphans = v.orphanCount ? `, ${v.orphanCount} canonical documents unlinked` : "";
    lines.push(`Lervo health: ${v.count} broken links${backlinks}${orphans}; freshness cycle.`);
  }
  if (m.find.status === "gap" && m.find.value !== null) {
    const v = m.find.value;
    const injected =
      v.lastInjectedAt === null
        ? "last recorded injection unknown"
        : `last injection ${duration(now.getTime() - Date.parse(v.lastInjectedAt))} ago`;
    const terminal =
      v.turnCount === undefined
        ? ""
        : `${v.selectedTurnCount}/${v.turnCount} turns selected governing documents, ${v.pathMentionCount} cited${v.pathMentionUnknownTurnCount ? `, unknown for ${v.pathMentionUnknownTurnCount} turns` : ""}; `;
    const percent = (rate: number | null) =>
      rate === null ? "unknown" : `${Math.round(rate * 100)}%`;
    const replay =
      v.replay == null
        ? ""
        : `; replay of ${v.replay.caseCount} past changes: recall ${percent(v.replay.recall)}, precision ${percent(v.replay.precision)}`;
    const missed = governanceGap(v);
    const named =
      v.codePathCount === undefined || v.codePathCount === 0
        ? ""
        : `; ${v.namedPathCount}/${v.codePathCount} changed code paths named by canon`;
    // Counts that began less than seven days ago say so before them, never as seven-day counts.
    const reach =
      v.countedSince === undefined || missed + named === ""
        ? ""
        : `; turn checks counted only for the last ${duration(now.getTime() - Date.parse(v.countedSince))}`;
    lines.push(
      `Lervo health: Find unproven in 7d (${terminal}${injected}; ${v.referencedCount} managed references${reach}${missed}${named}${replay}); context preparer.`,
    );
  }
  const unknown = unknownLines(m);
  if (unknown !== null) lines.push(unknown.whole);
  const tag = ` [age ${age}]`;
  const brief = new Map<string, string>();
  if (unknown !== null) {
    const suffix = lines.length === 1 ? tag : "";
    brief.set(singleLine(unknown.whole + suffix), singleLine(unknown.brief + suffix));
  }
  if (lines[0] !== undefined) lines[0] += tag;
  return capped(lines.map(singleLine), new Set(failureLines.map(singleLine)), brief, age);
}
