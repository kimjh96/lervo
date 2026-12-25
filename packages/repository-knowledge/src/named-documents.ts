const BETWEEN_NAMES = /[\s"'`“”‘’()<>[\]{},;:|*=]+/u;
/** A piece of text up to its Markdown extension. A Korean particle may follow the name directly. */
const DOCUMENT_NAME = /^(?:\.\/)?(.*[^/]\.mdx?)(?![A-Za-z0-9_-])/iu;

/**
 * The documents a request names by file name, by the end of their path, or by their whole path, in
 * the order it names them. A name several documents share decides none of them, unless it is the
 * whole path of one; it stays an ordinary search word.
 */
export function documentsNamedIn(request: string, paths: readonly string[]): string[] {
  const names = new Set(
    request.split(BETWEEN_NAMES).flatMap((piece) => DOCUMENT_NAME.exec(piece)?.[1] ?? []),
  );
  const named = new Set<string>();
  for (const name of names) {
    const ending = `/${name}`;
    const holders = paths.filter((path) => path === name || path.endsWith(ending));
    const document = holders.includes(name) ? name : holders.length === 1 ? holders[0] : undefined;
    if (document !== undefined) named.add(document);
  }
  return [...named];
}
