// The rows of a session record database (ADR-1217), read and set as another process would.
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

const DELIVERY_STATES =
  ".lervo/state/terminal-integration/knowledge-delivery/states-v1.sqlite" as const;
const SEND_BACKS = ".lervo/state/knowledge/send-backs-v1.sqlite" as const;
export const SESSION_RECORDS = { deliveryStates: DELIVERY_STATES, sendBacks: SEND_BACKS } as const;
type SessionRecordsPath = (typeof SESSION_RECORDS)[keyof typeof SESSION_RECORDS];

export interface StoredSessionRow {
  name: string;
  kind: string;
  changed_at: number;
  content: string;
}

function using<T>(root: string, path: SessionRecordsPath, run: (database: DatabaseSync) => T): T {
  const database = new DatabaseSync(resolve(root, path));
  try {
    return run(database);
  } finally {
    database.close();
  }
}

export const sessionRows = (root: string, path: SessionRecordsPath): StoredSessionRow[] =>
  using(
    root,
    path,
    (database) =>
      database
        .prepare("SELECT * FROM records ORDER BY name")
        .all() as unknown as StoredSessionRow[],
  );

/** Adds rows as they stand, and sets the change time of those already there. */
export const addSessionRows = (
  root: string,
  path: SessionRecordsPath,
  rows: readonly StoredSessionRow[],
  othersChangedAt: number | null = null,
): void =>
  using(root, path, (database) => {
    if (othersChangedAt !== null)
      database.prepare("UPDATE records SET changed_at = ?").run(othersChangedAt);
    const add = database.prepare(
      "INSERT INTO records (name, kind, changed_at, content) VALUES (?, ?, ?, ?)",
    );
    database.exec("BEGIN");
    for (const { name, kind, changed_at, content } of rows)
      add.run(name, kind, changed_at, content);
    database.exec("COMMIT");
  });

/** What a write refused by `refuseSessionWrites` says. */
export const REFUSED_WRITE = "this state takes no write";
/** Lets every read through and fails every write, until `allowSessionWrites`. */
export const refuseSessionWrites = (root: string, path: SessionRecordsPath): void =>
  using(root, path, (database) =>
    database.exec(
      `CREATE TRIGGER refused BEFORE INSERT ON records BEGIN SELECT RAISE(ABORT, '${REFUSED_WRITE}'); END`,
    ),
  );
export const allowSessionWrites = (root: string, path: SessionRecordsPath): void =>
  using(root, path, (database) => database.exec("DROP TRIGGER refused"));

/** Puts a text in the place of every row's. */
export const setSessionContent = (root: string, path: SessionRecordsPath, content: string): void =>
  using(root, path, (database) => {
    database.prepare("UPDATE records SET content = ?").run(content);
  });
