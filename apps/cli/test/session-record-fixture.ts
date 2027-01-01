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

/** Puts a text in the place of every row's. */
export const setSessionContent = (root: string, path: SessionRecordsPath, content: string): void =>
  using(root, path, (database) => {
    database.prepare("UPDATE records SET content = ?").run(content);
  });
