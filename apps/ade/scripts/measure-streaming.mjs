// The streaming harness's driver (ADE motion, "A reply streams"; ADE performance, "Measurement").
// It builds the page of `harness/streaming`, which mounts the real conversation and streams a long
// Markdown reply into it, opens the page in a headless WebKit, and reports frame times, dropped
// frames, the WebContent process's CPU, and how long streamed text trailed its arrival. It opens
// no window, so it can run while the Mac is in use; a busy Mac still raises its figures, so it
// measures every build in turn within each round and reports the median of the rounds.
//
// The WebKit is Playwright's build, not the shell's system webview, and the page has no session
// host. `measure-webview.mjs` measures the release shell end to end; this one compares two builds
// of the conversation's own work.
//
//   node scripts/measure-streaming.mjs build <directory>
//   node scripts/measure-streaming.mjs measure [--rounds 5] [--only "three agents at once"] \
//     <label>=<directory>... > results.json
//   node scripts/measure-streaming.mjs capture <output directory> <label>=<directory>...
//
// `build` builds the working tree's page into a directory, so one built from another revision
// compares against it. It needs Playwright's WebKit: `npx playwright install webkit`, and
// `LERVO_PLAYWRIGHT` set to the directory of `playwright-core` when it is not installed here.
/* global document, requestAnimationFrame -- the functions handed to the page run in it */
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FRAME_MS = 1000 / 60;
const VIEWPORT = { width: 960, height: 720 };

const sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

async function build(directory) {
  const { build: viteBuild } = await import("vite");
  const { default: react } = await import("@vitejs/plugin-react");
  await viteBuild({
    root: join(root, "harness/streaming"),
    configFile: false,
    base: "./",
    logLevel: "warn",
    plugins: [react()],
    resolve: {
      alias: [
        {
          find: /^@formatjs\/icu-messageformat-parser$/u,
          replacement: "@formatjs/icu-messageformat-parser/no-parser.js",
        },
      ],
    },
    build: { target: "safari16", outDir: resolve(directory), emptyOutDir: true },
  });
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
};

/** Serves a built page's directory on a free local port. */
function serve(directory) {
  const base = resolve(directory);
  const server = createServer((request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    const file = join(base, path === "/" ? "index.html" : path);
    if (!file.startsWith(base) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      // An isolated page reads the clock finer than WebKit's 1 ms, which frame times need.
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
    });
    createReadStream(file).pipe(response);
  });
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () =>
      done({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() }),
    );
  });
}

async function webkit() {
  const require = createRequire(import.meta.url);
  const location = process.env.LERVO_PLAYWRIGHT ?? "playwright-core";
  try {
    return require(location).webkit;
  } catch {
    throw new Error(
      "Playwright is not installed here; set LERVO_PLAYWRIGHT to the directory of playwright-core.",
    );
  }
}

/** CPU seconds from `ps`'s `[[hh:]mm:]ss.cc` time. */
function cpuSeconds(value) {
  return value
    .split(":")
    .map(Number)
    .reduce((total, part) => total * 60 + part, 0);
}

/** The CPU seconds of every WebKit process, by process identifier, with its role. */
function webkitProcesses() {
  return execFileSync("ps", ["-A", "-o", "pid=,time=,comm="], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/u))
    .filter((match) => match !== null && match[3].includes("com.apple.WebKit"))
    .map(([, pid, time, command]) => ({
      pid: Number(pid),
      cpu: cpuSeconds(time),
      role: ["WebContent", "GPU", "Networking"].find((role) => command.includes(role)) ?? "other",
    }));
}

/** Opens a built page in a WebKit of its own and hands it to `use` with its processes. */
async function withPage(directory, options, use) {
  const site = await serve(directory);
  const before = new Set(webkitProcesses().map((process) => process.pid));
  const browser = await (await webkit()).launch();
  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 2,
      reducedMotion: options.reducedMotion === true ? "reduce" : "no-preference",
    });
    const page = await context.newPage();
    await page.goto(site.url);
    await page.waitForFunction(() => globalThis.__harness !== undefined);
    await page.waitForSelector('[role="log"]');
    const own = () => webkitProcesses().filter((process) => !before.has(process.pid));
    return await use(page, own);
  } finally {
    await browser.close();
    site.close();
  }
}

/** Runs one scenario of the page and adds the CPU its processes spent while it ran. */
async function scenario(directory, name, argument) {
  return withPage(directory, {}, async (page, processes) => {
    // The page's own start, its first layout and its compiling, is not the scenario's work.
    await sleep(1500);
    const started = processes();
    const startedAt = performance.now();
    const report = await page.evaluate(
      ([scenarioName, value]) => globalThis.__harness[scenarioName](value),
      [name, argument],
    );
    const seconds = (performance.now() - startedAt) / 1000;
    const spent = {};
    for (const process of processes()) {
      const earlier = started.find((old) => old.pid === process.pid)?.cpu ?? 0;
      spent[process.role] = (spent[process.role] ?? 0) + process.cpu - earlier;
    }
    const percent = (role) => Math.round(((spent[role] ?? 0) / seconds) * 1000) / 10;
    return {
      ...report,
      webContentCpuPercent: percent("WebContent"),
      gpuCpuPercent: percent("GPU"),
    };
  });
}

const SCENARIOS = [
  ["at rest", "idle", undefined],
  ["one long reply", "run", 1],
  ["three agents at once", "run", 3],
  ["stamped lines at the fastest rate", "trail", undefined],
];

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return Math.round(value * 100) / 100;
}

/** Each numeric figure's median over the rounds, and every round's value beside it. */
function summary(rounds) {
  const figures = {};
  for (const [name, value] of Object.entries(rounds[0] ?? {})) {
    if (typeof value !== "number") {
      figures[name] = [...new Set(rounds.map((round) => round[name]))].join(" | ");
      continue;
    }
    const values = rounds.map((round) => round[name]);
    figures[name] = { median: median(values), rounds: values };
  }
  return figures;
}

async function measure(builds, rounds, only) {
  const results = {};
  const scenarios = SCENARIOS.filter(([title]) => only === undefined || title === only);
  if (scenarios.length === 0) throw new Error(`No scenario is named "${only}".`);
  for (let round = 0; round < rounds; round += 1) {
    for (const [title, name, argument] of scenarios) {
      // The builds alternate their order, so neither always runs on the warmer machine.
      const order = round % 2 === 0 ? builds : [...builds].reverse();
      for (const [label, directory] of order) {
        process.stderr.write(`round ${round + 1}: ${title}, ${label}\n`);
        ((results[title] ??= {})[label] ??= []).push(await scenario(directory, name, argument));
        await sleep(500);
      }
    }
  }
  return Object.fromEntries(
    Object.entries(results).map(([title, byBuild]) => [
      title,
      Object.fromEntries(Object.entries(byBuild).map(([label, each]) => [label, summary(each)])),
    ]),
  );
}

/**
 * The moments a capture shows, each as where the reply stops: `until` is the text the reply has
 * shown, and `then` the text that arrives and stays unfinished while the capture is taken.
 */
const MOMENTS = [
  {
    name: "unclosed-bold",
    until: "먼저 결론입니다. ",
    then: "**도착한 글자를 늦추지",
  },
  {
    name: "half-table-header",
    until: "### 비교\n\n",
    then: "| 항목 | 지금 | 바꾼 뒤 | 비고 |\n| --- | -",
  },
  {
    name: "half-table-rows",
    until: "### 비교\n\n",
    then: "| 항목 | 지금 | 바꾼 뒤 | 비고 |\n| --- | --- | --- | --- |\n| 보여 주는 단위 | 글자 | 단어, 한국어는 어절 | 마감은 같은 120 ms |\n| 닫히지 않은 `**` | 기호가",
  },
  {
    name: "open-code-fence",
    until: "only changes where a frame may stop:\n\n",
    then: "```ts\n/** Where a frame may stop revealing: after a run of whitespace, never inside a word. */\nexport function wordBoundary(text: string",
  },
  {
    name: "unclosed-link",
    until: "and neither does a ",
    then: "[link to the motion specification](docs/specifications/execution/prod",
  },
];

/** A new paragraph starts: the capture shows it part-way into its arrival and then at rest. */
const PARAGRAPH = {
  until: "아래에 원인과 바꿀 점을 순서대로 적었습니다.",
  then: "\n\nThe short version in English: reveal whole words ",
};

const SHOT_HEIGHT = 330;

/** A picture of the reply's end: the last lines the conversation shows. */
async function shot(page, file) {
  const end = await page.evaluate(() => {
    const rows = document.querySelectorAll('[role="log"] [data-kind="agent_message"]');
    return rows[rows.length - 1]?.getBoundingClientRect().bottom ?? 0;
  });
  const top = Math.max(0, Math.min(end + 20, VIEWPORT.height) - SHOT_HEIGHT);
  await page.screenshot({
    path: file,
    clip: { x: 0, y: top, width: VIEWPORT.width, height: SHOT_HEIGHT },
  });
}

/** Shows the reply up to `moment.until`, streams `moment.then`, and waits for the pace to pass. */
async function arrive(page, moment) {
  await page.evaluate(
    ([until, then]) => {
      const harness = globalThis.__harness;
      const end = harness.reply.indexOf(until);
      if (end === -1 || !harness.reply.includes(then)) throw new Error("harness_moment_missing");
      harness.mount(harness.reply.slice(0, end + until.length));
      globalThis.__arrive = () => harness.append(then);
    },
    [moment.until, moment.then],
  );
  await sleep(600);
  await page.evaluate(() => globalThis.__arrive());
}

async function capture(output, builds) {
  mkdirSync(output, { recursive: true });
  for (const [label, directory] of builds) {
    for (const reducedMotion of [false, true]) {
      const suffix = reducedMotion ? "-reduced-motion" : "";
      await withPage(directory, { reducedMotion }, async (page) => {
        for (const moment of reducedMotion ? [] : MOMENTS) {
          await arrive(page, moment);
          await sleep(400);
          await shot(page, join(output, `${label}-${moment.name}.png`));
        }
        await arrive(page, PARAGRAPH);
        // Two frames bring the paragraph's first words; its arrival is then held part-way.
        const held = await page.evaluate(async () => {
          const frame = () => new Promise((done) => requestAnimationFrame(done));
          for (let waited = 0; waited < 4; waited += 1) await frame();
          const running = document
            .getAnimations()
            .filter((animation) => animation.playState === "running");
          for (const animation of running) {
            animation.pause();
            animation.currentTime = 80;
          }
          return running.length;
        });
        await shot(page, join(output, `${label}-new-paragraph-at-80ms${suffix}.png`));
        await page.evaluate(() => {
          for (const animation of document.getAnimations()) animation.finish();
        });
        await sleep(300);
        await shot(page, join(output, `${label}-new-paragraph-at-rest${suffix}.png`));
        process.stderr.write(
          `${label}${suffix}: ${held} animation(s) ran as the paragraph started\n`,
        );
      });
    }
  }
}

function buildsFrom(argumentsList) {
  return argumentsList
    .filter((argument) => argument.includes("="))
    .map((argument) => {
      const [label, directory] = argument.split("=");
      if (!existsSync(join(directory, "index.html")))
        throw new Error(`${directory} holds no built harness page; run build first.`);
      return [label, directory];
    });
}

const [command, ...rest] = process.argv.slice(2);
if (command === "build" && rest[0] !== undefined) {
  await build(rest[0]);
} else if (command === "measure") {
  const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
  const rounds = Number(option("--rounds") ?? 5);
  const results = await measure(buildsFrom(rest), rounds, option("--only"));
  process.stdout.write(`${JSON.stringify({ frameMs: FRAME_MS, rounds, results }, null, 2)}\n`);
} else if (command === "capture" && rest[0] !== undefined) {
  await capture(rest[0], buildsFrom(rest.slice(1)));
} else {
  process.stderr.write("Usage: see the header of scripts/measure-streaming.mjs.\n");
  process.exit(2);
}
