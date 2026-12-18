# opencode-harness-kit

**English** · [Français](README.fr.md)

A harness for [opencode](https://opencode.ai) that lets a **small local model** build reliable software. It
was tested with Qwen4-35B-A3B quantized to 2 bits on a 12 GB GPU, and it also works with stronger models.

**Principle: the model proposes, deterministic mechanisms decide.**
- A quality gate decides when a task is done.
- An independent oracle decides whether a test is correct.
- A black-box acceptance phase decides whether the software meets the spec.
- Coded guardrails, not prompts, decide what is allowed.

Results on the original project, a French income-tax simulator in Symfony written end to end by the small
model:
- 23 of 23 tasks finished green;
- 108 tests;
- 64% fewer tokens sent to the model;
- no session above 64K tokens of context.

The details are in [`docs/ETUDE-DE-CAS.md`](docs/ETUDE-DE-CAS.md), a case study written in French.

![Project run](docs/diagrams/harness-run.png)

> **Language note:** agent prompts, tool messages and the docs under `docs/` are in French. The model can
> still write code and comments in any language. Some command names are French too: `recette` means
> *acceptance testing*.

## Requirements

- Linux or macOS (on Windows, use WSL).
- [opencode](https://opencode.ai) **v2**: the kit writes v2 config keys (`agents`, `permissions`). Tested with v2.5.1.
- Node.js ≥ 22, `git`, `curl`.
- A model configured in opencode, local (llama.cpp, Ollama…) or remote.
- [Bun](https://bun.sh), only to run the tests.

## Installation

```bash
git clone https://github.com/PublicVar/opencode-harness-kit.git
cd opencode-harness-kit
node install.mjs --dry-run   # show what would be done
node install.mjs             # install (idempotent; backs up your config before any change)
```

Or in one line. The script clones the repository into `~/.local/share/opencode-harness-kit`, then runs the
installer:

```bash
curl -fsSL https://raw.githubusercontent.com/PublicVar/opencode-harness-kit/main/install.sh | sh
```

| Action | Command |
|---|---|
| Update | `git pull && node install.mjs` (or rerun the `curl` line) |
| Uninstall | `node install.mjs --uninstall`: removes the kit and restores your config; machine memory is kept |
| Test the guardrails | `bun test tests/` (38 deterministic tests) |

Environment variables:
- `OPENCODE_CONFIG_HOME`: opencode config directory (default `~/.config/opencode`).
- `HARNESS_BIN_DIR`: where the tool links go (default `~/.local/bin`, which must be on your `PATH`).

### What gets installed

| Where | What |
|---|---|
| `~/.config/opencode/plugins/` | `harness-guard.ts`, `harness-context.ts`, `harness-memory.ts`, loaded by every opencode instance |
| `~/.config/opencode/opencode.jsonc` | 7 agents (`harness-research`, `-spec`, `-build`, `-planner`, `-critic`, `-oracle`, `-recette`) and the permissions for the `oc-*` tools, between `>>> harness-kit` markers. The rest of your config is untouched; the file is created if missing. |
| `~/.config/opencode/harness/` | tools, config library, presets, templates, machine memory, logs for non-harness projects |
| `~/.local/bin/` | links `oc-harness`, `oc-verify`, `oc-gate`, `oc-doctor`, `oc-help`, `oc-fetch`, `oc-memo`, `oc-calc`, `oc-probe`, `oc-live` |

Each install makes a timestamped backup of your config in `~/.config/opencode/backup-harness-*`.

## Two levels of action

### In every opencode session, even outside a harness project

**Base guardrails:**
- no access outside the project;
- secrets are unreadable;
- the control plane is protected: `.opencode/`, `.git/`, lock files, dependencies;
- shell commands are analysed segment by segment. Blocked: privilege escalation, disk wiping, outbound network, exfiltration, subshells, interactive programs, destructive git, global installs;
- the shell environment is scrubbed, so no inherited token reaches the agent;
- secrets are redacted from tool outputs;
- loops are detected.

**Context:** old tool outputs are masked and old reasoning is pruned, in batches, so the server's KV cache stays reusable.

**Memory:** the machine's lessons (`oc-memo --global`) are injected into the context.

### In a harness project driven by `oc-harness`

A harness project is one that contains `.harness/harness.json`. The driver adds:
- an outer loop: one fresh session per attempt, a pinned task card, unneeded tools removed;
- a quality gate made of named, stack-agnostic **gates** (syntax, lint, types, test, …) filled by the preset, plus built-in gates that catch test tampering (`diff`, `test-integrity`) and a malformed, unclear or untested spec (`spec-format`, `spec-clarity`, `spec-coverage`);
- an interview agent (`oc-harness spec`, agent `harness-spec`) that writes the spec in that format with you;
- a researcher (`oc-harness research`, agent `harness-research`) that searches web sources and returns a fact sheet quoted
  word for word, checked offline by the `sources` gate; the only agent that reads the web, it cannot run anything.
  The other agents read those sheets; when a fact is missing they write `SOURCE MANQUANTE : <question>` and the driver
  runs the research, then restarts them (the sheet is listed in `.harness/a-relire.md` for review);
- a syntax check after every file an agent writes (gates of level `edit`), reported in the tool result;
- a model per agent role (`models`), refused if it is not served on this machine (`models.localOnly`);
- a deliverables check, plan verification commands that are filtered and corrected;
- an oracle that checks new tests before they are locked and arbitrates test-versus-code conflicts;
- a lock on committed tests;
- merging of deadlocked tasks, self-repair, and a preflight check;
- black-box acceptance testing, where a gap must be proven and "nothing to report" must be backed by probes;
- stack rules: allowed packages, forbidden commands, protected paths;
- anti-paralysis limits for the `harness-*` agents.

Interactive use of opencode is not restricted: the driver rules only apply to the `harness-*` agents.

## Starting a project

```bash
cd my-project
oc-harness init                 # detects the stack (php-symfony, node, python, generic), or --preset X
oc-harness research "income tax brackets 2026"   # when the need depends on public rules: fact sheet
                                # docs/sources/<topic>.md, quoted and checked (review it, commit it)
oc-harness spec                 # interview with the harness-spec agent: writes docs/SPEC.md in the expected format
                                # (requirements REQ-1…, reference examples); or: oc-harness spec --from notes.md
$EDITOR docs/SPEC.md            # review it: the need + REFERENCE EXAMPLES (they become the oracle for tests)
$EDITOR AGENTS.md .harness/harness.json   # stack, conventions, allowed packages, probe
git add -A && git commit -m "spec"
oc-doctor --smoke               # tools, gates required by the profile, models (local, known, reachable, calls a tool)
oc-harness plan                 # planner writes PLAN.md, critic reviews it, planner revises
oc-harness recette              # builds the whole plan, then acceptance round(s) + fix-up tasks
oc-harness status               # progress; also: oc-harness card T05, oc-harness config
```

The [guide](docs/GUIDE.md), in French, explains:
- the order in which agents run, and why this works with a small model;
- how memory is built, searched and selected;
- how task size is bounded;
- the measured savings.

## Configuration: `.harness/harness.json`

Sources are merged in this order:
1. safe defaults;
2. the preset;
3. `~/.config/opencode/harness/config.json` (machine settings);
4. the project.

Arrays are appended; `["__replace", …]` replaces them. Main keys:

| Key | Role | Example |
|---|---|---|
| `preset` | base stack | `"php-symfony"`, `"node"`, `"python"`, `"generic"` |
| `verify.full` / `verify.quick` | quality gate (default: `oc-verify`, which runs the gates) | `"bin/verify"` |
| `gates` | named gates `{cmd, report, file, level, scope, match, if, min, fallback, off}`; see [ARCHITECTURE.md](docs/ARCHITECTURE.md) | `{"test":{"cmd":"npx vitest run --reporter=junit --outputFile=.harness/out/junit.xml","report":"junit","file":".harness/out/junit.xml"}}` |
| `profile` | gate types `oc-doctor` expects: `minimal`, `standard`, `strict` | `"strict"` |
| `diff`, `spec` | settings of the built-in `diff` gate (`maxLines`, `grading`, `forbid`, `strictScope`) and of the spec gates (`sections`, `vague`, `unresolved`, `idPattern`) | `{"maxLines":400}` |
| `research` | web research: `trusted` (official domain families, e.g. `gouv.fr`), `requireOfficial`, `dir`, `search`, `maxSectionTokens`, `passes`, `auto` (research on `SOURCE MANQUANTE`), `autoMax` | `{"trusted":["bofip.impots.gouv.fr"]}` |
| `models` | model per role (`default`, `research`, `spec`, `build`, `planner`, `critic`, `oracle`, `recette`) and `localOnly` (default `true`) | `{"default":"llamacpp/qwen3-coder","critic":"llamacpp/gemma4"}` |
| `checks` | legacy format, still read: `{name, cmd, quick, if, okIfEmpty}` | `{"name":"tests","cmd":"npm test","if":"package.json"}` |
| `hygiene` | stray files and dead code (php, py, js, ts) | `{"deadCode":{"sourceDirs":["src"]}}` |
| `paths` | `deliverableRoot`, `tests` (prefixes), `testFile` (regex), `containerRoots` | `{"containerRoots":[["/app/","app/"]]}` |
| `verifAllow` | regexes of verification commands allowed in the plan | `"^npm test$"` |
| `commandList` | fixes non-existent commands (`prefix`, `list`) | `{"prefix":"bin/console ","list":"bin/console list --raw"}` |
| `packages` | allowlists per package manager (otherwise audit only) | `{"npm":["^@types/"],"pip":["^pytest$"]}` |
| `shellDeny`, `protect`, `secretRead` | rules added to the base ones | `{"re":"^docker\\b","why":"…"}` |
| `network.allowHosts` | reachable hosts (default: localhost) | `["localhost"]` |
| `setup`, `preflight` | run before a build; a failing preflight stops everything | `{"name":"php","cmd":"php -m \| grep -q intl"}` |
| `docs` | `spec`, `knowledge` (knowledge base), `examples` (oracle) | |
| `probe` | acceptance probe: `cmd`, `usage`, `allow` (permitted CLI commands) | `oc-probe run -- node src/cli.js 100 20` |
| `recette.scenarios` | mandatory acceptance scenarios | |
| `plan` | `minTasks`, `maxFiles`, `firstTask` (regex) | |
| `context` | `keepResults`, `batch`, `keepReasoning`, `warnRatio`, `contextTokens` | |
| `modelUrl` | model-server preflight; by default derived from each role's model provider (`baseURL` + `/models`) | `"http://127.0.0.1:8080/v1/models"` |
| `appUrl` | running application, for `oc-live` (or `HARNESS_APP_URL`) | `"http://127.0.0.1:8000"` |

## Tools

| Tool | Role |
|---|---|
| `oc-help` | lists every kit command; `oc-help <command>` prints its usage |
| `oc-fetch` | structured web reading for the researcher: `search`, page outline, `--section`, `--find`; never a local or private address |
| `oc-harness` | driver: `init`, `research`, `trust`, `spec`, `plan`, `run`, `recette`, `status`, `card`, `config`, `models`, `help`; `--model provider/model` |
| `oc-verify` | quality gate: the gates up to `full` (`quick`, `ci` for other levels); prints failures only |
| `oc-gate` | `list` the gates, run some (`oc-gate test types`), a level (`--level edit --files a.php`), `--record` the test baseline |
| `oc-doctor` | readiness check: tools, gates required by the profile, models per role, versions; `--smoke` asks each model to call a tool |
| `oc-memo` | validated memory: `add fait/lecon` (fact/lesson), `search`, `list`, `inject`; `--global` for the machine |
| `oc-calc` | the oracle's safe calculator (no arbitrary code execution) |
| `oc-probe` | HTTP (localhost) or CLI probe (`run -- …`, allowed commands only), with `--grep`, `--absent`, `--status` |
| `oc-live` | probe for Symfony UX Live components (php-symfony preset) |

## Known limitations

- Messages, agent prompts and docs are **in French** (see the language note above).
- The plugins use opencode v2's plugin API, which is not well documented. A major opencode release may need
  an update; `bun test tests/` catches breakage in the guardrails.
- If a `context-sentinel.ts` plugin is present, it is moved to `plugins-disabled/` because it does the same
  job as `harness-context`. Uninstalling restores it.

## Documentation (in French)

- [`docs/GUIDE.md`](docs/GUIDE.md): usage, agents and their order, guardrails, memory, task size, savings.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): generic gates (contract, levels, built-in anti-cheating gates, profiles, presets) and models per role.
- [`docs/ETUDE-DE-CAS.md`](docs/ETUDE-DE-CAS.md): the original project, detailed design choices, and the 17
  incidents that led to each mechanism.
- [`docs/diagrams/`](docs/diagrams/): interactive diagrams (standalone HTML).

## License

[MIT](LICENSE)
