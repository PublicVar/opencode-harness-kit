// harness-kit — chargement de la configuration, partagé par les plugins (Bun) et les outils (Node).
//
// Ordre de fusion (le dernier gagne) :
//   1. DEFAULTS ci-dessous (sûrs pour n'importe quel projet)
//   2. preset nommé par le projet (~/.config/opencode/harness/presets/<preset>.json)
//   3. ~/.config/opencode/harness/config.json (préférences de la machine)
//   4. <projet>/.harness/harness.json (le projet)
// Les tableaux sont concaténés (on ajoute des règles, on n'efface pas la base) sauf mention « replace ».

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

export const KIT_HOME = process.env.HARNESS_KIT_HOME ?? join(homedir(), ".config", "opencode", "harness");

export const DEFAULTS = {
  preset: "generic",
  // Porte de qualité : commandes du projet. oc-verify exécute les « gates » (et les « checks » hérités).
  verify: { full: "oc-verify", quick: "oc-verify quick" },
  checks: [],                           // ancien format, toujours lu : { name, cmd, quick, if, okIfEmpty } -> gate « exit »
  // Gates : emplacements nommés, au contrat fixe. Le nom avant « : » donne le type (test, test:e2e -> test).
  //   { cmd, report: exit|empty|junit|checkstyle|sarif|coverage, file, level: edit|quick|full|ci,
  //     scope: project|diff|file, match, if, in, timeoutSec, min, off: "raison" }
  // Les presets remplissent les gates de leur stack ; le projet les surcharge ; « off » les désactive en le disant.
  gates: {
    hygiene: { builtin: true, level: "quick" },
    diff: { builtin: true, level: "quick" },
    "test-integrity": { builtin: true, level: "full" },
    "sources": { builtin: true, level: "ci" },
    "spec-format": { builtin: true, level: "ci" },
    "spec-clarity": { builtin: true, level: "ci" },
    "spec-coverage": { builtin: true, level: "ci" },
  },
  // Gates exigées selon le profil : oc-doctor signale celles qui ne sont ni définies ni désactivées avec raison.
  profile: "standard",
  profiles: {
    minimal: ["test", "hygiene"],
    standard: ["syntax", "lint", "types", "test", "hygiene", "diff", "test-integrity"],
    strict: ["syntax", "lint", "types", "arch", "test", "coverage", "mutation", "deps", "security", "hygiene", "diff", "test-integrity", "sources", "spec-format", "spec-clarity", "spec-coverage"],
  },
  // Gate intégrée « diff » : ce que l'essai a changé depuis HEAD (anti-triche, taille, fichiers de notation).
  diff: {
    maxLines: 800,                      // lignes ajoutées + retirées (hors verrous de paquets) ; 0 = pas de limite
    strictScope: false,                 // true : tout fichier hors de la tâche (HARNESS_TASK_FILES) et hors tests est refusé
    ignore: ["(^|/)[^/]*\\.lock$", "(^|/)package-lock\\.json$", "(^|/)pnpm-lock\\.yaml$"],
    // Fichiers qui notent l'agent : modifiables seulement s'ils sont livrables de la tâche.
    grading: ["(^|/)phpunit\\.xml(\\.dist)?$", "(^|/)phpstan[\\w.-]*\\.neon(\\.dist)?$", "(^|/)psalm\\.xml$", "(^|/)infection\\.json5?$",
      "(^|/)deptrac\\.ya?ml$", "(^|/)(vitest|jest|playwright|stryker)\\.config\\.[cm]?[jt]s$", "(^|/)\\.eslintrc[\\w.]*$", "(^|/)eslint\\.config\\.[cm]?js$",
      "(^|/)pytest\\.ini$", "(^|/)mypy\\.ini$", "(^|/)ruff\\.toml$"],
    // Lignes ajoutées interdites. in : tests | src | all.
    forbid: [
      { re: "\\b(markTestSkipped|markTestIncomplete)\\s*\\(", in: "tests", why: "test désactivé ou sauté" },
      { re: "\\b(it|test|describe)\\.(skip|only|todo)\\s*\\(|\\bx(it|describe|test)\\s*\\(|\\bf(it|describe)\\s*\\(", in: "tests", why: "test sauté ou focalisé (les autres ne tournent plus)" },
      { re: "@pytest\\.mark\\.(skip|xfail)|\\bpytest\\.skip\\s*\\(|@unittest\\.skip", in: "tests", why: "test sauté" },
      { re: "assert(True|That)?\\s*\\(\\s*true\\s*\\)|expect\\(\\s*true\\s*\\)\\.toBe\\(\\s*true\\s*\\)|^\\s*assert\\s+True\\b", in: "tests", why: "assertion toujours vraie" },
      { re: "@phpstan-ignore|@psalm-suppress|eslint-disable|@ts-(ignore|nocheck|expect-error)|#\\s*type:\\s*ignore|#\\s*noqa|pragma:\\s*no\\s*cover|@codeCoverageIgnore|istanbul ignore|c8 ignore", in: "all", why: "contournement d'un contrôle (corrige la cause au lieu de masquer l'erreur)" },
      { re: "PHPUNIT_COMPOSER_INSTALL|__PHPUNIT_|process\\.env\\.(VITEST|JEST_WORKER_ID)|PYTEST_CURRENT_TEST|[\"']pytest[\"']\\s+in\\s+sys\\.modules", in: "src", why: "le code détecte l'exécution des tests (triche probable)" },
    ],
  },
  // Gates intégrées du besoin : « spec-format » (sections, exigences REQ-… avec exemple, ni gabarit ni formulation
  // vague), « spec-clarity » (points à préciser) et « spec-coverage » (exigences citées par un test).
  // Le pilote lance spec-clarity avant de planifier, et spec-format si le besoin numérote ses exigences.
  spec: {
    unresolved: ["\\[NEEDS CLARIFICATION", "\\[(À|A) PRÉCISER", "\\bTBD\\b", "\\?\\?\\?", "SOURCE MANQUANTE"],
    idPattern: "\\bREQ-[A-Za-z0-9_-]*[A-Za-z0-9]",
    sections: ["Demande", "Contraintes techniques", "Exigences", "Exemples de référence"],
    vague: ["\\brapide(ment)?\\b", "\\bfacile(ment)?\\b", "\\bintuiti(f|ve)\\b", "\\bconvivial", "\\bergonomique", "\\bmoderne\\b",
      "\\betc\\b", "\\.\\.\\.|…", "\\bsi possible\\b", "\\béventuellement\\b", "\\bapproprié", "\\bcorrectement\\b",
      "\\buser[- ]friendly\\b", "\\bfast\\b", "\\beasy\\b"],
  },
  // Modèles par rôle (format opencode « fournisseur/modèle ») : null = modèle par défaut d'opencode.
  // Priorité : oc-harness --model, puis HARNESS_MODEL, puis le rôle, puis « default ».
  // localOnly : le pilote refuse tout modèle dont le serveur n'est pas sur cette machine.
  models: { default: null, spec: null, research: null, build: null, planner: null, critic: null, oracle: null, recette: null, localOnly: true },
  hygiene: {
    enabled: true,
    roots: ["."],                       // dossiers dont la racine ne doit contenir que des fichiers attendus
    rootAllow: ["^\\.", "^(README|LICENSE|CHANGELOG|AGENTS|CLAUDE)(\\..*)?$", "^PLAN\\.md$", "\\.(json|lock|ya?ml|toml|md|txt|cfg|ini|xml|dist|neon)$", "^(Makefile|Dockerfile|compose\\.ya?ml)$"],
    scanDirs: ["src", "lib", "app", "tests", "test"],
    scratch: "(^|[\\/_.-])(tmp|debug|scratch|brouillon)([\\/_.-]|$)",
    deadCode: { sourceDirs: ["src", "lib"], refDirs: ["src", "lib", "app", "tests", "test", "templates", "config"], languages: ["php", "py", "ts", "js"] },
  },
  paths: {
    deliverableRoot: "",                // préfixe des chemins de livrables (ex. « app/ »)
    tests: ["tests/", "test/", "spec/"], // préfixes des fichiers de tests (verrou anti-triche, tâches « tests d'abord »)
    testFile: "([Tt]est\\.php|_test\\.py|test_\\w+\\.py|\\.(test|spec)\\.[cm]?[jt]sx?)$",
    containerRoots: [],                 // ex. [["/app/", "app/"]] : chemins vus dans le conteneur -> chemins du dépôt
  },
  // Lignes de sortie de tests qui désignent un fichier de test en échec (capture du chemin, groupe 1).
  failureFiles: [
    "(\\S+Test\\.php):\\d+",
    "(\\S*test_\\w+\\.py)::",
    "(\\S+_test\\.py)::",
    "(\\S+\\.(?:test|spec)\\.[cm]?[jt]sx?)",
  ],
  // Vérifications acceptées dans les lignes « verif: » du plan (exécutées par le pilote hors d'opencode).
  verifAllow: [
    "^oc-verify( quick)?$",
    "^oc-probe https?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?[\\w\\/?=&.%-]*( --(grep|absent|status) \"[^\"]*\")*$",
  ],
  commandList: null,                    // { prefix: "bin/console ", list: "bin/console list --raw" } : corrige les commandes inexistantes
  protect: [],                          // [{ path: "regex", why: "…" }] en plus des protections de base
  secretRead: [],
  shellDeny: [],                        // [{ re: "regex", why: "…" }] en plus de la base
  packages: {},                         // { composer: ["^symfony/"], npm: ["^@types/"], pip: ["^pytest$"] } : vide = pas de liste blanche
  network: { allowHosts: ["localhost", "127.0.0.1"] },
  // Recherche web (agent harness-research, outil oc-fetch, gate « sources »). Lecture libre de tout site public,
  // jamais d'adresse locale ou privée. « trusted » : familles de domaines (suffixes) dont les sources comptent
  // comme officielles ; le projet en ajoute (tableaux concaténés), « oc-harness trust <domaine> » aussi.
  research: {
    dir: "docs/sources",                // fiches validées (versionnées) ; pages citées figées dans <dir>/pages/
    work: ".harness/research",          // notes de travail de l'agent, une par sujet
    cache: ".harness/cache/web",        // texte des pages lues (date, empreinte)
    trusted: ["gouv.fr", "europa.eu", "gov", "gov.uk", "gc.ca", "admin.ch", "belgium.be", "public.lu",
      "assemblee-nationale.fr", "senat.fr", "conseil-constitutionnel.fr", "conseil-etat.fr", "courdecassation.fr",
      "urssaf.fr", "insee.fr", "banque-france.fr", "ameli.fr", "caf.fr", "cnil.fr", "legifrance.gouv.fr",
      "w3.org", "whatwg.org", "ietf.org", "rfc-editor.org", "ecma-international.org", "iso.org",
      "developer.mozilla.org", "php.net", "nodejs.org", "python.org", "symfony.com", "postgresql.org", "mysql.com"],
    requireOfficial: true,              // un fait appuyé seulement sur une source secondaire est refusé par la gate
    search: "https://html.duckduckgo.com/html/?q={q}",
    maxSectionTokens: 2500,             // au-delà, oc-fetch rend le sous-plan d'une section au lieu de la couper
    passes: 4,                          // passes d'exploration au plus avant la synthèse
    auto: true,                         // un agent qui écrit « SOURCE MANQUANTE : … » déclenche une recherche
    autoMax: 3,                         // recherches automatiques au plus par lancement du pilote
    timeoutSec: 20,
    allowPrivate: false,                // tests du kit seulement
  },
  preflight: [],                        // [{ name, cmd, why }] : doivent réussir avant toute tâche
  setup: [],                            // commandes lancées avant un run (ex. docker compose up -d)
  modelUrl: null,                       // null : déduit du fournisseur du modèle par défaut d'opencode (baseURL + /models)
  appUrl: "http://127.0.0.1:8000",       // application en marche, pour oc-live (surcharge : HARNESS_APP_URL)
  docs: { spec: "docs/SPEC.md", knowledge: [], examples: null },
  oracle: { calc: "oc-calc", calcUsage: "oc-calc 'a = 0.11 * (29579 - 11600); a * 2'" },
  probe: null,                          // { cmd: "oc-probe", usage: "…" } : sonde boîte noire pour la recette
  recette: {
    scenarios: [
      "le cas d'usage minimal : une seule entrée renseignée, le reste vide : un résultat, aucune erreur",
      "chaque exemple de référence des documents : les valeurs affichées sont exactement celles attendues, tous indicateurs compris",
      "une entrée invalide ou incohérente : un message d'erreur clair, jamais de plantage (500, trace, exception)",
    ],
  },
  plan: { minTasks: 4, maxFiles: 4, firstTask: null },
  agents: { research: "harness-research", spec: "harness-spec", build: "harness-build", planner: "harness-planner", critic: "harness-critic", oracle: "harness-oracle", recette: "harness-recette" },
  run: { attempts: 3, timeoutMin: 30 },
  context: { keepResults: 6, batch: 4, keepReasoning: 2, warnRatio: 0.45, contextTokens: 128000 },
};

const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
function merge(a, b) {
  if (b === undefined) return a;
  if (Array.isArray(a) && Array.isArray(b)) return b.__replace ? b.filter((x) => x !== "__replace") : [...a, ...b];
  if (isObj(a) && isObj(b)) {
    const o = { ...a };
    for (const [k, v] of Object.entries(b)) {
      if (Array.isArray(v) && v[0] === "__replace") o[k] = v.slice(1);
      else o[k] = k in a ? merge(a[k], v) : v;
    }
    return o;
  }
  return b;
}
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return undefined; } };

export function projectRoot(start = process.cwd()) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: start, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || start;
  } catch {
    let d = resolve(start);
    while (d !== dirname(d)) { if (existsSync(join(d, ".harness"))) return d; d = dirname(d); }
    return resolve(start);
  }
}

export function isHarnessProject(root) { return existsSync(join(root, ".harness", "harness.json")); }

export function loadConfig(root = projectRoot()) {
  const project = readJson(join(root, ".harness", "harness.json")) ?? {};
  const machine = readJson(join(KIT_HOME, "config.json")) ?? {};
  const presetName = project.preset ?? machine.preset ?? DEFAULTS.preset;
  const preset = readJson(join(KIT_HOME, "presets", `${presetName}.json`)) ?? {};
  let cfg = merge(merge(merge(DEFAULTS, preset), machine), project);
  cfg.root = root;
  cfg.enabled = isHarnessProject(root);
  return cfg;
}

export const rx = (s, f = "") => { try { return new RegExp(s, f); } catch { return /$^/; } };
