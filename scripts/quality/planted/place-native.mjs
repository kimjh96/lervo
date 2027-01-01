// Places the native files of the base's own run in the checkout in the current directory:
//   node place-native.mjs <artifact directory>
// The transfer of the checks takes files of its own run alone. These come from another one, so this
// asks the same reader to hold them against the sources of the checkout, and then places them.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { NATIVE_FOLDER } from "./settings.mjs";

const artifactDirectory = resolve(process.argv[2]);
const root = process.cwd();
const load = (path) => import(pathToFileURL(resolve(root, "scripts", path)).href);
const { nativeFileSyncSourceHash } = await load("shared/native-file-sync-artifact.mjs");
const { nativeCasSourceHash } = await load("shared/native-cas-artifact.mjs");
const { readNativeRuntimeArtifact } = await load("shared/native-runtime-artifact.mjs");
const { restoreNativeRuntimePackages } = await load("distribution/lib/native-runtime-restore.mjs");
const artifact = await readNativeRuntimeArtifact(resolve(artifactDirectory, NATIVE_FOLDER), {
  required: true,
  casRequired: true,
  expectedSyncHash: await nativeFileSyncSourceHash(root),
  expectedCasHash: await nativeCasSourceHash(root),
});
await restoreNativeRuntimePackages(root, artifact);
