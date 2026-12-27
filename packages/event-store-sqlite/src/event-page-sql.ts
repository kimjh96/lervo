/** Which way a page walks from its sequence bound: `after` oldest first, `before` newest first. */
export type EventPageSide = "after" | "before";

const PAGE_SIDES = {
  after: { bound: ">", order: "ASC" },
  before: { bound: "<", order: "DESC" },
} as const satisfies Record<EventPageSide, { bound: string; order: string }>;

/**
 * One page of events of several types as a single statement, so the page comes from one read
 * snapshot: separate queries would let a writer commit between them and a later page skip an
 * event. Each branch reads one type through the type index. SQLite answers `type IN (two or more)`
 * through the (project, seq) index instead and filters every later row, a scan of the whole
 * history. Parameters per branch are the project, the type, the sequence bound, and the limit,
 * then the overall limit.
 */
export function typeFilteredPageSql(typeCount: number, side: EventPageSide): string {
  const { bound, order } = PAGE_SIDES[side];
  const branch = `SELECT * FROM (SELECT * FROM events WHERE project_id = ? AND type = ? AND seq ${bound} ? ORDER BY seq ${order} LIMIT ?)`;
  return `${Array.from({ length: typeCount }, () => branch).join(" UNION ALL ")} ORDER BY seq ${order} LIMIT ?`;
}

/**
 * One page of one run's events, of every type when `typeCount` is 0, read through the run index.
 * The unary `+` keeps SQLite from the type index, which it otherwise prefers for one type: that
 * reads the whole project's events of the type to find one run's, 20,911 rows for a session with 9
 * (pli_59a97c7d). Parameters are the project, the run, the types, the sequence bound, and the limit.
 */
export function runPageSql(typeCount: number, side: EventPageSide): string {
  const { bound, order } = PAGE_SIDES[side];
  const types =
    typeCount === 0
      ? ""
      : `AND +type IN (${Array.from({ length: typeCount }, () => "?").join(", ")}) `;
  return `SELECT * FROM events WHERE project_id = ? AND run_id = ? ${types}AND seq ${bound} ? ORDER BY seq ${order} LIMIT ?`;
}
