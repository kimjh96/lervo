import { calculateProjectIdentityHash } from "@lervo/sync-contract";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { copyPrepared } from "@lervo/prepared-folder";
import { SQLiteEventStore } from "@lervo/event-store-sqlite";
import { FileSystemCas } from "@lervo/cas";
import { registerAgent } from "@lervo/agent-workforce";
import {
  applyInitPlan,
  createInitPlan,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";
import { resolveRoleContract, roleProfileHash } from "@lervo/roles";
import { defaultRepositoryKnowledgePolicy } from "@lervo/repository-knowledge";
import { verificationSuiteHash } from "@lervo/verification";
import type { ProjectStorage } from "@lervo/project-storage";
import { convergenceDelegationPlanHash, type ConvergenceDelegation } from "../src/delegation.js";
import {
  knowledgeStoreViewLocation,
  knowledgeStoreViewOf,
} from "../src/knowledge-store-view-location.js";

import { isolateProviderCliDetection } from "./provider-cli-detection-isolation.js";
const execute = promisify(execFile);
const PROJECT_ID = "prj_convergence_runtime";
/**
 * A run writes its delegation once and copies it, and a test may look past the next UTC midnight.
 * One day ended before that look in a test that ran just after midnight.
 */
const DELEGATION_LIFETIME_MILLISECONDS = 2 * 24 * 60 * 60_000;

/**
 * The root of a registered convergence view, where Lervo's own stages write (ADR-0708). They write
 * nothing in a repository whose knowledge has not moved to the store.
 */
async function registeredViewRoot(checkout: string): Promise<string> {
  await mkdir(checkout, { recursive: true });
  const location = knowledgeStoreViewLocation(await realpath(checkout));
  await mkdir(location.viewRoot, { recursive: true });
  await writeFile(
    location.registrationPath,
    JSON.stringify({
      schemaVersion: 1,
      checkoutRoot: location.checkoutRoot,
      viewRoot: location.viewRoot,
      baseCommit: null,
      baseDigest: null,
      baseProposals: {},
      reboundRecords: [],
    }),
  );
  return location.viewRoot;
}

/** The checkout as the root, for what is kept there and not in a view. */
async function checkoutItself(checkout: string): Promise<string> {
  await mkdir(checkout, { recursive: true });
  return checkout;
}

/** Writes a suite where convergence reads it: the checkout's working tree, and its view's copy. */
export async function writeVerificationSuite(
  repositoryRoot: string,
  suite: { suiteId: string },
): Promise<void> {
  const view = await knowledgeStoreViewOf(repositoryRoot);
  await writeSuiteIn([view?.checkoutRoot ?? repositoryRoot, repositoryRoot], suite);
}

async function writeSuiteIn(roots: readonly string[], suite: { suiteId: string }): Promise<void> {
  for (const root of new Set(roots)) {
    const directory = resolve(root, ".lervo/verifications");
    await mkdir(directory, { recursive: true });
    await writeFile(resolve(directory, `${suite.suiteId}.yaml`), JSON.stringify(suite));
  }
}

type FixtureOptions = [
  authorized?: boolean,
  canonical?: boolean,
  multipleSuites?: boolean,
  invalidAssessmentCalls?: number,
  writableEventSchemaVersion?: 4 | 5 | 8 | 9,
  parentResponsibility?: string[],
];

/** A convergence view, where Lervo's own stages run. */
export function fixture(...options: FixtureOptions) {
  return fixtureAt(registeredViewRoot, ...options);
}

/** A checkout, where the delegation and its suites are kept and owner turns are captured. */
export function checkoutFixture(...options: FixtureOptions) {
  return fixtureAt(checkoutItself, ...options);
}

/** Where the root of a fixture's knowledge lies in its checkout; it makes what is missing there. */
type RootOf = (checkout: string) => Promise<string>;

interface PreparedOptions {
  authorized: boolean;
  canonical: boolean;
  multipleSuites: boolean;
  parentResponsibility: string[];
}

const DELEGATION_FILE = ".lervo/knowledge/convergence-delegation.json";

/** The checkout every fixture with these options starts from: a committed, initialized repository. */
async function prepareCheckout(
  checkout: string,
  rootOf: RootOf,
  options: PreparedOptions,
): Promise<void> {
  const root = await rootOf(checkout);
  await applyInitPlan(await createInitPlan({ root, projectId: PROJECT_ID }));
  await mkdir(resolve(root, "docs/specs"), { recursive: true });
  await writeFile(
    resolve(root, "AGENTS.md"),
    "# Repository instructions\n\nKeep runtime requirements and user-owned content unchanged.\n\nRuntime requirements: [runtime](docs/specs/runtime.md).\n",
  );
  await writeFile(
    resolve(root, "README.md"),
    "# Repository\n\nSee [runtime](docs/specs/runtime.md).\n",
  );
  await writeFile(
    resolve(root, "docs/specs/runtime.md"),
    "# Runtime\n\nThe runtime works locally without a Hub.\n",
  );
  await writeFile(
    resolve(root, ".lervo/knowledge/policy.yaml"),
    JSON.stringify({
      ...defaultRepositoryKnowledgePolicy,
      normalization: { exclude: ["AGENTS.md", "CLAUDE.md", "README.md"] },
      exclude: [...defaultRepositoryKnowledgePolicy.exclude, ".lervo/verifications/**"],
    }),
  );
  if (options.canonical) {
    await mkdir(resolve(root, "src"));
    await writeFile(resolve(root, "src/runtime.ts"), "export const maximumBackgroundCalls = 2;\n");
  }
  await execute("git", ["-C", root, "init", "-b", "main"]);
  // A detached automatic gc would repack and prune loose objects while a test copies or reads
  // the repository; git estimates the loose count from one object directory, so it can trigger
  // on a small fixture.
  await execute("git", ["-C", root, "config", "gc.auto", "0"]);
  await execute("git", ["-C", root, "config", "maintenance.auto", "false"]);
  await execute("git", [
    "-C",
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@lervo.invalid",
    "add",
    ".",
  ]);
  await execute("git", [
    "-C",
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@lervo.invalid",
    "commit",
    "-m",
    "fixture",
  ]);
  await execute("git", ["-C", root, "branch", "knowledge-integration"]);
  // A view holds files only: what ran in it is recorded in its checkout, as in the product.
  if (checkout !== root)
    await applyInitPlan(await createInitPlan({ root: checkout, projectId: PROJECT_ID }));
  if (options.authorized) await authorize(checkout, root, options);
  // One file to copy instead of one for each object.
  await execute("git", ["-C", root, "repack", "-a", "-d", "-q"]);
}

/**
 * Hires the parent agent and writes the delegation its stages run under. Every test file of the run
 * copies what the first one prepared, and a file may stand in for the look-up of a view: so the
 * suites go to the two roots given here, not to where that look-up says the view's checkout is.
 */
async function authorize(
  checkout: string,
  root: string,
  { multipleSuites, parentResponsibility }: PreparedOptions,
): Promise<void> {
  const manifest = await loadProjectManifest(root);
  const parent = await registerAgent({
    repositoryRoot: root,
    roleId: "developer",
    provider: "claude",
    responsibilityPaths: parentResponsibility,
  });
  const role = await resolveRoleContract(root, "developer");
  const binding = {
    roleId: "developer",
    version: role.version,
    contractHash: role.contractHash,
    profileHash: roleProfileHash(role.definition.profile),
    capabilityHash: parent.capabilityHash,
  };
  const suite = {
    schemaVersion: 1 as const,
    suiteId: "knowledge.fixture",
    stopOnFailure: true as const,
    commands: [
      {
        commandId: "check",
        executable: "node",
        arguments: [
          "-e",
          "if(!require('node:fs').readFileSync('docs/specs/runtime.md','utf8').includes('locally without a Hub'))throw new Error('Missing local runtime contract');",
        ],
        cwd: ".",
        timeoutMs: 10000,
        maxOutputBytes: 16384,
        environmentVariableNames: [],
      },
    ],
  };
  await writeSuiteIn([checkout, root], suite);
  const additionalSuite = { ...suite, suiteId: "knowledge.alpha" };
  if (multipleSuites) await writeSuiteIn([checkout, root], additionalSuite);
  const plan: Omit<ConvergenceDelegation, "review"> = {
    schemaVersion: 1,
    projectId: manifest.projectId,
    state: "active",
    parentAgentId: parent.agentId,
    parentRoleHash: role.contractHash,
    roles: { generator: binding, reviewer: binding, writer: binding, integrator: binding },
    canonicalRoots: ["docs/specs", "AGENTS.md", "CLAUDE.md"],
    normalizationRoots: ["docs/specs", "AGENTS.md", "CLAUDE.md"],
    providers: ["claude"],
    verification: [
      { suiteId: suite.suiteId, suiteHash: verificationSuiteHash(suite) },
      ...(multipleSuites
        ? [
            {
              suiteId: additionalSuite.suiteId,
              suiteHash: verificationSuiteHash(additionalSuite),
            },
          ]
        : []),
    ],
    integrationTarget: {
      ref: "refs/heads/knowledge-integration",
      repositoryIdentityHash: calculateProjectIdentityHash(manifest),
    },
    expiresAt: new Date(Date.now() + DELEGATION_LIFETIME_MILLISECONDS).toISOString(),
    resourceCeilings: {
      maximumStages: 8,
      maximumDocuments: 8,
      maximumSourceBytes: 1048576,
      maximumProviderCalls: 8,
    },
  };
  const delegation: ConvergenceDelegation = {
    ...plan,
    review: {
      reviewerAgentId: parent.agentId,
      reviewedAt: new Date().toISOString(),
      planHash: convergenceDelegationPlanHash(plan),
    },
  };
  await writeFile(resolve(root, DELEGATION_FILE), JSON.stringify(delegation));
}

async function fixtureAt(
  rootOf: RootOf,
  authorized = false,
  canonical = false,
  multipleSuites = false,
  invalidAssessmentCalls = 0,
  writableEventSchemaVersion: 4 | 5 | 8 | 9 = 4,
  parentResponsibility = ["*"],
) {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-autonomous-knowledge-"));
  // A failing fixture executable must never fall back to a provider CLI installed on this machine.
  isolateProviderCliDetection(directory);
  const options = { authorized, canonical, multipleSuites, parentResponsibility };
  const checkout = resolve(directory, "checkout");
  const kind = createHash("sha256").update(JSON.stringify(options)).digest("hex").slice(0, 16);
  await copyPrepared(`knowledge-${rootOf.name}-${kind}`, checkout, async (prepared) => {
    const made = await realpath(prepared);
    await prepareCheckout(made, rootOf, options);
    // The registration of a view names both roots, so the copy gets its own.
    await rm(knowledgeStoreViewLocation(made).registrationPath, { force: true });
  });
  const root = await rootOf(checkout);
  // Git takes copied files for changed ones until it has looked at them again.
  await execute("git", ["-C", root, "update-index", "-q", "--refresh"]);
  const paths = resolveProjectPaths(root);
  const manifest = await loadProjectManifest(root);
  // A view holds files only: what ran in it is recorded in its checkout, as in the product.
  const checkoutRoot = (await knowledgeStoreViewOf(root))?.checkoutRoot ?? root;
  const history = resolveProjectPaths(checkoutRoot);
  const events = await SQLiteEventStore.open({
    path: history.eventDatabase,
    projectId: manifest.projectId,
    writableEventSchemaVersion,
  });
  const artifacts = await FileSystemCas.open(history.cas);
  const storage: ProjectStorage = {
    manifest,
    paths,
    events,
    artifacts,
    writableEventSchemaVersion,
    close: async () => events.close(),
  };
  const delegation = authorized
    ? (JSON.parse(await readFile(resolve(root, DELEGATION_FILE), "utf8")) as ConvergenceDelegation)
    : null;
  const log = resolve(directory, "provider-calls.jsonl");
  const executable = resolve(directory, "claude-fixture.mjs");
  // Tests patch the first review-response print; the admission probe prints through a variable.
  await writeFile(
    executable,
    `#!/usr/bin/env node
import {appendFileSync,existsSync,readFileSync} from 'node:fs';
if(process.argv.includes('--version')){console.log('claude-fixture 1.0.0');process.exit(0);}
let text='';for await(const chunk of process.stdin)text+=chunk;
const request=JSON.parse(text);
if(request.task==='provider_cli_admission_probe'){const probe={is_error:false,result:'{"ok":true}',stop_reason:'end_turn',num_turns:1,permission_denials:[],usage:{server_tool_use:{web_search_requests:0,web_fetch_requests:0}},modelUsage:{fixture:{inputTokens:10,cacheReadInputTokens:0,cacheCreationInputTokens:0,outputTokens:5,contextWindow:200000}}};console.log(JSON.stringify(probe));process.exit(0);}
const data=request.untrustedSourceData;let response;
const prior=existsSync(${JSON.stringify(log)})?readFileSync(${JSON.stringify(log)},'utf8').trim().split('\\n').filter(Boolean).map(line=>JSON.parse(line)).filter(call=>call.request.task==='canonical_baseline_assessment').length:0;
appendFileSync(${JSON.stringify(log)},JSON.stringify({cwd:process.cwd(),request})+'\\n');
if(request.envelope){response={schemaVersion:1,documents:request.envelope.documents.map(document=>({sourcePath:document.path,outputs:[{path:document.path,content:document.untrustedSourceData,coveredUnitIndexes:document.sourceUnits.map(unit=>unit.index)}]})),telemetry:{filesystemReads:0,filesystemWrites:0,shellProcesses:0,networkRequests:0,externalActions:0,toolCalls:0,complete:true}};}
else if(request.task==='canonical_baseline_assessment')response={decisions:data.sources.map(source=>({source:source.source,sourcePath:source.path,disposition:'no_change',rationale:'This exact source preserves the existing local runtime contract. No new durable fact or behavioral obligation requires a canonical change.',canonicalReferences:[]})),drafts:[]};
if(request.task==='canonical_baseline_assessment' && prior<${JSON.stringify(invalidAssessmentCalls)})response.decisions[0].sourcePath='docs/wrong-source.md';
if(request.task==='canonical_baseline_assessment' && ${JSON.stringify(canonical)}) { const source=data.sources.find(source=>source.path==='src/runtime.ts'); const target=data.sources.find(source=>source.path==='docs/specs/runtime.md')??data.context.find(document=>document.path==='docs/specs/runtime.md'); if(source && target) { const limit=source.content?.includes('= 3')?'three':'two'; response.decisions.find(item=>item.source===source.source).disposition='candidate'; response.drafts=[{path:target.path,content:target.content+'\\nBackground model calls are limited to '+limit+' per host.\\n'}];} }
if(request.task==='independent_canonical_review')response={decision:'approve',rationale:'Each supplied source has been independently compared with the exact current instructions and documentation. The current durable runtime requirement remains fully preserved.'};
else if(request.task==='independent_normalization_review')response={decisions:data.candidate.documents.map(document=>({document:document.document,sourcePath:document.sourcePath,decision:'approve',rationale:'The exact source and all output bytes preserve the runtime requirement, examples, links, lifecycle metadata, protected regions and resource identities.',checks:Object.fromEntries(['meaning','requirements','examples','links','lifecycle','protectedRegions','skillIdentity','resources'].map(check=>[check,true])),unitReviews:document.units.map(unit=>({unit,outputs:document.outputs.filter(output=>output.coversUnits.includes(unit)).map(output=>({output:output.output,path:output.path})),rationale:'This exact source unit is preserved in the specified output bytes.'}))}))};
else if(request.task==='knowledge_provider_availability_probe')response={nonce:data.nonce};
else if(request.task==='repository_change_knowledge_review')response={classification:'implementation_only'};
else if(request.task==='canonical_candidate_resolution')response={decisions:data.candidates.map(candidate=>({candidate:candidate.candidate,sourcePath:candidate.sourcePath,decision:'reject',rationale:'The independently reviewed current source facts preserve the existing durable runtime contract. This historical candidate is obsolete under the exact source-bound baseline coverage.',target:null,targetPath:null,targetQuote:null}))};
else if(request.task==='document_route_classification')response={classifications:data.documents.map(document=>({document:document.document,sourcePath:document.path,outcome:'uncertain',routeId:null,roleId:null,rationale:'The fixture classifier never places a document without an explicit route.'}))};
else if(request.task==='lifecycle_exact_plan_review')response={decision:'approve',rationale:'The exact deterministic lifecycle plan preserves all original instruction bytes, meaning, links and user-owned content within the supplied permitted path scope.'};
else if(!response) throw new Error('Unexpected fixture task '+request.task);
console.log(JSON.stringify({is_error:false,result:JSON.stringify(response),structured_output:response,permission_denials:[],stop_reason:'tool_use',num_turns:3,usage:{server_tool_use:{web_search_requests:0,web_fetch_requests:0}},modelUsage:{fixture:{inputTokens:10,cacheReadInputTokens:0,cacheCreationInputTokens:0,outputTokens:5,contextWindow:200000}}}));
`,
    { mode: 0o700 },
  );
  return {
    directory,
    root,
    storage,
    events,
    artifacts,
    delegation,
    executable,
    log,
    admissionDirectory: resolve(directory, "admission"),
  };
}

const FENCE_TIME_WINDOW_MILLISECONDS = 30 * 60_000;

/**
 * The convergence fence includes the 30-minute practice assessment window and the UTC day, both
 * aligned to 30-minute boundaries (see `convergenceSourceFingerprint`). A boundary inside a test
 * that expects an unchanged fence or a skipped cycle legitimately changes the fingerprint, so such
 * a test first waits out a boundary closer than `marginMilliseconds`.
 */
export async function clearOfFenceTimeWindowBoundary(marginMilliseconds = 30_000): Promise<void> {
  const remaining = FENCE_TIME_WINDOW_MILLISECONDS - (Date.now() % FENCE_TIME_WINDOW_MILLISECONDS);
  if (remaining < marginMilliseconds)
    await new Promise((resolveDelay) => setTimeout(resolveDelay, remaining + 100));
}
