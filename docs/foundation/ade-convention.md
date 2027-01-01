# Lervo ADE convention

Status: `proposed`
As of: 2026-11-23

This profile extends the [code convention](code-convention.md) for the Lervo ADE that [ADR-0613](../decisions/execution/applications/0613-host-provider-clis-in-a-first-party-development-environment.md) proposes: the Rust session host and the React user interface. The code convention stays authoritative. This profile adds the rules the owner set for the ADE: it runs on the Lervo core, keeps a strict structure, performs at its best at all times, is ready for cloud hosting and for more languages, and accepts new providers without rework.

## The Lervo core is the foundation

The ADE is a surface and a process host over the Lervo core. It never becomes a second implementation of it.

- **Core owns every decision.** Workstreams, workspaces, context delivery, policy, verification, evidence, knowledge, and model selection stay in the existing Lervo packages. The ADE adds presentation (the UI), process hosting (the session host), and application commands that compose existing core packages.
- **No parallel logic.** An ADE feature that needs a decision the core lacks adds it to the owning core package, with that package's tests and documentation. It never adds the decision to the UI or the session host.
- **One host endpoint.** The UI talks to one endpoint per host, the session host. The session host forwards application commands to the host's resident Lervo application process, which runs the core in Node. This avoids starting a Node process per action. A one-shot `lervo` CLI call is the fallback when the resident process is unavailable.
- **Core failures stay visible.** When a core command fails or reports attention, the ADE shows the core's code and parameters. It never hides the failure or substitutes its own state. A line may say the failure in a sentence for the owner and open to "Code: {code}" with its parameters, as a failed send or stop does under the reply card. A work or stop notice (`work_*`, `stop_*`) shows no separate code, because its name is its code.
- **Core contract tests cover ADE paths.** Each application command the ADE uses has core tests for its success and failure meanings before the ADE depends on it.

## Structure

The owner's design principles, separation of concerns, no bloat, encapsulation, modularity, and extensibility, apply to every change from its first line, not only when a check runs. The rules below are examples of those principles, not their limit: a change that obeys every listed rule but couples concerns, widens a surface, or hard-codes a variation still violates the convention.

### Layers

Each side has four layers. Dependencies point inward only.

| Layer       | Session host (Rust)                                                                    | UI (React)                                                                                | May depend on          |
| ----------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------- |
| Contract    | `session-protocol`: generated message types and the protocol version                   | the protocol package: the same generated types                                            | nothing                |
| Domain      | `session-core`: session lifecycle, conversation index, scrollback, pure state machines | `features/*/model`: view models and state transitions; `ports/`: the interfaces they need | Contract               |
| Adapters    | one crate per external boundary: PTY, stream process, local transport, segment store   | `platform/*`: session-host client, OS integration                                         | Contract, domain ports |
| Composition | the `session-host` binary wires adapters to the domain                                 | `main.tsx` builds the adapters; `app/` binds models to them and mounts features           | all layers above       |

- Domain code performs no I/O. It does not import process, filesystem, network, PTY, Tauri, or DOM APIs. Effects enter through ports (Rust traits and TypeScript interfaces) that adapters implement.
- In the UI, `ports/` holds those interfaces, the request failure type, and the hooks that give views their adapters. Views and models depend on `ports/`, never on an I/O adapter. Views may use presentation helpers from `platform/`, such as keyboard shortcuts.
- Composition code only wires. It holds no decisions. A decision the frame needs, such as which view the main area shows, is a selector in a feature's model.
- Each adapter owns one external system.

### Features in the UI

- Each feature, such as `start`, `workspaces`, or `conversation`, lives in `features/<name>/` with `model/` (state, selectors, transitions), `view/` (components), and `index.ts` (its public surface).
- Components render props and dispatch intents. They do not fetch data, parse protocol messages, or hold business rules.
- A feature imports another feature only through its `index.ts`, which exports only what other features and `app/` use. Tests import the module they test directly, and so do the pages the headless checks open, `apps/ade/test/harness`: they are tests of this package, and an index exports nothing that only a test needs ([encapsulation](code-convention/encapsulation.md), E3). What an index does export, a page takes from there; the lint rule `through-entry` (`scripts/quality/lib/eslint-public-entry-rule.mjs`) refuses its inner path.
- A feature whose model other features use gives it a model entry, `model/index.ts`, which its `index.ts` re-exports. Another feature's model imports only that entry, because `index.ts` also loads the views, and a model must not load a view even indirectly.
- Import-boundary lint rules (`adeLayerRules` in `eslint.config.js`) enforce the layers in `src/`: models import no adapter, view, or `@lervo/ui` module, and reach another feature only through its model entry; views create no store, except presentation state with an inline exception that says so; features never import `app/` or an I/O adapter; and `ports/`, `platform/`, and the [design system packages](ade-convention/design-system-packages.md) import no feature. Everything else in `apps/ade/` outside `test/` imports a feature through its `index.ts`.
- The shared components and the design tokens form the design system. The components are built on headless primitives and the tokens, and know nothing about Lervo concepts. [Design system packages](ade-convention/design-system-packages.md) records where they live, their folders and exports, how to import them, who owns them, how the site and documentation use them, and the steps to add a component.

### Component folders

- Each component of the ADE, of the catalog, and of `@lervo/ui` has a folder of its own, named for it in PascalCase, even when it is one file: `app/FrameBox/FrameBox.tsx`. A component file declares that one component.
- The folder is flat. Beside the component it holds the files only that component uses: its stylesheet `<Name>.module.css`, its helpers, and `Lazy<Name>.tsx`, the module that loads the component's chunk late.
- A small component that only one other uses takes a folder too, named for its concern so it stands apart from the feature's others: `AgentName/`, not `Name/`. No component is private in another's file. A `.tsx` file that exports no component, such as a table of catalog entries, declares none.
- A helper that several components use stays in `view/`, or in a folder named in kebab-case for its concern, such as `conversation-list/`. A stylesheet that several components share is named in kebab-case too. A component never imports the stylesheet of another's folder: a class that only it uses is in its own, and what a parent decides for a child, such as the room above a row's speaker line, reaches it as a custom property.
- The folder has an `index.ts` that exports what other modules use of it, and nothing else. Other folders import the folder (`../AgentName`, never `../AgentName/AgentName`), its own files import each other directly, and tests import the file they test. Where a `Lazy<Name>.tsx` loads the component late, the index exports that module's names and not the component, so nothing loads the chunk early. The feature's `index.ts` stays the feature's public surface.
- The lint rule `component-folder` (`scripts/quality/lib/eslint-component-folder-rule.mjs`) reads what each module declares and rejects a component outside its folder, a second component in a file, exported or private, a subfolder, a folder without its `index.ts`, an import that reaches past another folder's `index.ts`, a stylesheet outside the folder of the component it is named for, or one imported from another component's folder. A component is a function, a class that extends `Component` or `PureComponent`, or a call of `memo`, `forwardRef`, or `lazy`, under a PascalCase name; what an exported component wraps, such as the `RowInner` of `memo(RowInner)`, is that component; a default export without a name goes by its file's. The rule does not see a component that another call makes, such as `styled(Row)`, one declared inside another component, one held in an object, or a stylesheet that nothing imports. Nor does it see an index that exports more than others use.
- A page under `apps/ade/test/harness` draws the app's components and imports none of their stylesheets, so a check sees what the app shows. A part that a page needs alone, such as `app/Sidebar`, is a component of its own. The lint rule `harness-stylesheet`, in the same file, refuses such an import.

### Size and cohesion

- The 400-line exact-content review in `scripts/code-convention-reviews.json` applies to `.rs`, `.ts`, and `.tsx` files.
- A component that mixes layout with state logic, or that serves more than one purpose, is a split signal. Its length alone is not: the owner removed a 150-line limit on 2026-11-23 as too tight.
- A Rust module that owns more than one state machine, or that mixes parsing with decisions, is a split signal.

### Encapsulation

- Rust items are private by default, and `pub(crate)` comes before `pub`. A crate exports only what its consumers use.
- TypeScript features and packages export through one `index.ts`. Deep imports fail lint.
- Mutable state has one owner. Each session's state belongs to its session actor in the session host. A feature's shared UI state belongs to one store in its model; state that belongs to one instance, such as an input card's attachments or one conversation's turn summaries, belongs to a store that instance creates from the model. Presentation state that performs no I/O, such as which tool lines are open, may stay in the view. Other code reads through messages or selectors.

### Extensibility and flexibility

- Variation goes behind named strategies or registries. Code never accumulates flags or `switch` statements over providers, conversation modes, or event kinds.
- Conversation rendering uses a registry from event kind to renderer. A new kind adds a schema entry and a renderer; the list code does not change.
- Settings are typed and schema-validated. Each feature switch is a named value with one owner.

### Enforcement

- **Rust.** `rustfmt`, `clippy` with `-D warnings`, `#![forbid(unsafe_code)]` unless a reviewed module needs unsafe code (`apps/ade/webview-occlusion`, `apps/ade/scroll-frames`, and `apps/ade/momentum-start` are the crates that do), and `cargo deny` for licenses and advisories. Code outside tests never calls `unwrap` or `expect`.
- **TypeScript.** Strict mode, the repository ESLint configuration, import-boundary rules, and a rule against string literals in JSX (see Localization).
- **Motion of what comes and goes.** ESLint rejects an element that a view shows only sometimes unless it sits in `Presence` or a `motion:` comment names its row of the [motion catalog](../specifications/execution/product-surfaces/ade-motion.md). Every feature follows the same motion without anyone remembering it.
- **Wrappers change no layout.** `Presence` and other motion wrappers take the layout role of what they wrap: in a flex or grid parent, the wrapper carries the item's sizing, such as `flex-basis` or `grid-column`, so the item lays out as it did unwrapped. A change that adds a wrapper captures the layout before and after. On 2026-11-29 the input card's tray sat beside its text because `c61bb94ce` wrapped it in a `Presence` place and left `flex-basis: 100%` on the inner element.
- **Craft.** Every change to the interface meets the [craft rules](../specifications/execution/product-surfaces/ade-craft.md) and is checked in the real app, state by state in light and dark, with each motion read frame by frame. The motion check rejects a glass surface that fades in.
- **Design values.** The interface tests run the motion check and the design value check (`scripts/check-literals.mjs`), so no stylesheet or component holds a color, size, or type value outside the token file ([design system](../specifications/execution/product-surfaces/ade-design-system.md), "Rules for values").
- **Repository gates.** `pnpm quality:check` lints and formats the ADE's TypeScript with the rest of the repository, and its 400-line review covers `.rs` files. `pnpm ade:check` builds the interface and runs `rustfmt`, `clippy`, the Rust tests, and `cargo deny`, whose open advisories fail a pull request only when it changes the Rust dependencies ([ADR-1216](../decisions/operations/services/test-reuse/1216-let-an-advisory-of-the-day-fail-only-who-changes-the-dependencies.md)). Code quality's "ADE checks" job runs it, but for the ADE's Vitest tests, which run in the test shards, on every pull request that changes an ADE input, and the required check fails when it fails ([ADR-0800](../decisions/operations/services/continuous-integration/0800-verify-the-ade-inside-the-required-check.md)); its result is the evidence. When an earlier run passed the same ADE inputs, the job takes that verdict and names the run ([ADR-1120](../decisions/operations/services/test-reuse/1120-reuse-the-ade-verdict-of-identical-inputs-and-end-the-run-of-a-closed-pull-request.md)). On the host, run only the tests a change touches, such as one Vitest file, one check script, or `cargo test -p <crate>`, and at most one Rust build or test at a time. A whole `pnpm ade:check` reads gigabytes and, run beside other agents' builds, stalled the shared Mac for seconds on 2026-12-06 (pli_2d2598a2). `apps/ade/rust-toolchain.toml` pins one Rust toolchain for the Mac, WSL, and CI.
- **Boundaries.** The package boundary checker and an ESLint import rule keep `@lervo/ade` free of Lervo workspace packages except `@lervo/session-host-contract`. The interface reaches Lervo only through the session-host protocol.
- **Commits.** Changes under `apps/ade/`, Rust included, use the `ade` commit scope.

## Technology stack

[Technology stack](ade-convention/stack.md) records the libraries the ADE uses and why. A new library follows the size and dependency rules of the performance part.

## Performance and resource use

Every resource the ADE uses must be at its best: CPU, memory, GPU, disk, energy, processes, and size. [Performance and resource use](ade-convention/performance.md) defines the rules for each resource, the handling of conversations that grow without bound, the measurement harness, and every budget. Budgets are release criteria.

## Cloud readiness

Cloud hosting is not built now. The foundation must let a remote session host arrive without changing the UI or the shape of the protocol.

- **Transport-independent protocol.** The UI talks to a session host through a versioned message protocol over an abstract transport. The local socket is the first transport. An authenticated remote transport is a later adapter.
- **Location-free identities.** Workspaces, sessions, and hosts have opaque IDs. Paths are repository-relative and appear only inside the host that owns them.
- **No filesystem access from the UI.** The UI reads files, diffs, and Lervo state through the session host, never by path.
- **Authentication from the start.** The local channel already performs a handshake that names the caller and its authority. A remote transport replaces the credential source, not the handshake.
- **Resumable sessions.** A reconnecting client resumes from its last applied sequence, so latency and dropped connections need no new mechanism.
- **Hosts as peers.** A cloud session host is one more host. Lervo's local-authority and Hub rules apply to it unchanged. Invariant 1 still holds: local work needs no Hub and no cloud.

## Localization

The ADE ships in English only. Every surface is still built for more languages.

- **Message catalogs.** All interface text comes from ICU MessageFormat catalogs keyed by feature. `en` is the only catalog. Lint rejects string literals in JSX and in user-facing Rust messages. One source catalog compiles into a start catalog and one catalog for each lazily loaded view, as [performance](ade-convention/performance.md) describes under "Size".
- **Codes across boundaries.** The session host and the Lervo core send stable codes with parameters, such as `workspace_start_failed` with `stage`. Only the UI turns them into text. A conversation notice may also carry a sentence, which the UI shows only for a code it does not know ([protocol](../specifications/execution/product-surfaces/ade-session-host-protocol.md), "A notice's sentence").
- **Platform formatting.** Dates, numbers, relative times, and plurals use the `Intl` APIs. Code never concatenates translated fragments.
- **Layout.** Styles use logical properties, such as `margin-inline-start`, so a right-to-left language needs no restyling. Labels tolerate longer text.
- **Locale choice.** The UI picks a locale from the OS, falls back to `en`, and stores the choice in settings.
- **Conversation text.** Messages from the user and the agent are never translated. They keep their own language.

## Providers

The ADE supports Claude Code and the Codex CLI first. Gemini, Grok, and later providers must be addable without changes to the UI, the session host, or other adapters.

- **One adapter per provider.** Each provider is one package behind `@lervo/adapter-contract`. The adapter owns everything specific to its provider: CLI detection and version, login inspection, the hosted launch descriptor, hook installation, decoding of the structured stream into common conversation events, and normalization of hooks into hosted observations.
- **Capabilities, not names.** Each adapter declares capabilities, such as `nativeConversation`, `sessionIdBinding`, `hooks`, `mcp`, and `systemPromptFile`. The UI and the session host read capabilities and never branch on a provider ID. A provider without `nativeConversation` offers only the CLI conversation. A provider without `hooks` records the unmanaged ladder.
- **A registry, not an enum.** Providers come from a registry of admitted adapters (ADR-0536). Code that accepts a fixed `codex|claude` value moves to the registry before a third provider lands.
- **Common contract tests.** Each adapter passes the shared adapter contract suite, including the hosted-session cases, before admission.
- **Model choice through roles.** Adapters take the provider, model, and effort from Lervo's model selection by role (ADR-0612), never from their own settings.

## Quality beyond the named requirements

[Quality requirements](ade-convention/quality.md) covers reliability, data integrity, security, privacy, accessibility, compatibility, cross-host parity, observability, and testing. These rules carry the same weight as the requirements above.
