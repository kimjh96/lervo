const SCHEME = "lervo-cas://";

/** The URI an artifact store reads an object by, from its `sha256:` content hash. */
export function artifactUri(contentHash: string): string {
  return `${SCHEME}${contentHash.replace(":", "/")}`;
}
