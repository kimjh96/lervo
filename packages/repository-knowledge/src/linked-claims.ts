import { loadStoredClaims, type StoredClaim } from "./store-reader.js";

/** The stored claims about each concept, by the concept's id. */
export async function loadClaimsByConcept(root: string): Promise<Map<string, StoredClaim[]>> {
  const claims = new Map<string, StoredClaim[]>();
  for (const { value } of await loadStoredClaims(root)) {
    if (value === null) continue;
    const linked = claims.get(value.conceptId);
    if (linked === undefined) claims.set(value.conceptId, [value]);
    else linked.push(value);
  }
  return claims;
}
