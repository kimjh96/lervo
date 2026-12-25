// Where the host's launch records are and how many it keeps: what the state files beside them share.
import { dirname, resolve } from "node:path";

import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

/**
 * Records kept per host; `retainRecords` chooses which. Lervo 0.73.0 and earlier keep the newest
 * this many by appending, so the bound stays the same for a host that rolls back.
 */
export const HOSTED_LAUNCH_RECORD_LIMIT = 256;

/** The host's record file, next to the repository registry in the user state directory. */
export function hostedLaunchRecordsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(defaultRepositoryRegistryPath(environment)), "hosted-launches.json");
}
