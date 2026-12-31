// The names the list knows its rows by, apart from the items' own IDs.
import type { ConversationItem } from "@lervo/session-host-contract";

/**
 * An item of the window. `rowId` names its row when the item's own ID cannot: the session host names
 * an item by its place in the index, so one that a start puts between saved items gives each later
 * ID to another item, and a list that knew its rows by those IDs took one row's height for another's
 * (pli_c8d06525).
 */
export type WindowItem = ConversationItem & { readonly rowId?: string };

/** The name of an item's row: the one it was given, or else the item's own ID. */
export function rowOf(item: { readonly itemId: string; readonly rowId?: string }): string {
  return item.rowId ?? item.itemId;
}

/** Saved items with a row name each, which no ID of the live session can equal. */
export function namedRows(saved: readonly ConversationItem[]): WindowItem[] {
  return saved.map((item) => ({ ...item, rowId: `saved:${item.itemId}` }));
}

/** An item with the row `known` has, as its newer copy takes its place. */
export function inRowOf(known: WindowItem, item: ConversationItem): WindowItem {
  return known.rowId === undefined ? item : { ...item, rowId: known.rowId };
}

/** An item in a row of its own, named after the index's `moves`th move; before any, by its ID. */
export function rowIn(moves: number | undefined, item: ConversationItem): WindowItem {
  return moves === undefined ? item : { ...item, rowId: `moved${moves}:${item.itemId}` };
}

/** Whether an item is the one known by its ID, as it was or changed since: an ID can move on. */
export function isSameItem(known: ConversationItem, item: ConversationItem): boolean {
  return known.kind === item.kind && known.createdAtMs === item.createdAtMs;
}

/** What an item says, whichever ID and row it has. */
function saysOf(item: WindowItem): string {
  const { itemId: _id, rowId: _row, createdAtMs: _at, ...says } = item;
  return JSON.stringify(says);
}

/**
 * The items of `page`, each in the row of the saved item it is. An item is the saved one when it says
 * the same, or is of the same kind and moment and says it otherwise now. Items can come between the
 * saved ones and saved ones can go, so the rows are those of the longest run the two hold in one order.
 */
export function inSavedRows(
  saved: readonly WindowItem[],
  page: readonly ConversationItem[],
): WindowItem[] {
  const said = saved.map(saysOf);
  const says = page.map(saysOf);
  const same = (at: number, to: number) => {
    const [was, is] = [saved[at], page[to]];
    if (was === undefined || is === undefined) return false;
    return said[at] === says[to] || (was.kind === is.kind && was.createdAtMs === is.createdAtMs);
  };
  const width = page.length + 1;
  // How many rows stay of the saved items from `at` on and the page's from `to` on.
  const stay = new Uint32Array((saved.length + 1) * width);
  const staysFrom = (at: number, to: number) => stay[at * width + to] ?? 0;
  for (let at = saved.length - 1; at >= 0; at -= 1)
    for (let to = page.length - 1; to >= 0; to -= 1)
      stay[at * width + to] = same(at, to)
        ? staysFrom(at + 1, to + 1) + 1
        : Math.max(staysFrom(at + 1, to), staysFrom(at, to + 1));
  let at = 0;
  return page.map((item, to) => {
    while (at < saved.length && !same(at, to) && staysFrom(at + 1, to) >= staysFrom(at, to + 1))
      at += 1;
    const known = saved[at];
    if (known === undefined || !same(at, to)) return item;
    at += 1;
    return inRowOf(known, item);
  });
}
