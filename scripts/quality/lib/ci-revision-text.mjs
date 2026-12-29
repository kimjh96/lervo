// Reads a file's text at a revision through GitHub's API, for jobs that check out nothing.

/** The text of `path` at `revision`. Throws when GitHub's answer has no content. */
export async function textAt(api, repository, path, revision) {
  const file = await api(`repos/${repository}/contents/${path}?ref=${revision}`);
  // GitHub answers a file over 1 MB with no content and the encoding `none`.
  if (file?.encoding !== "base64" || typeof file.content !== "string")
    throw new Error(`no content in GitHub's answer (encoding ${file?.encoding})`);
  return Buffer.from(file.content, "base64").toString("utf8");
}
