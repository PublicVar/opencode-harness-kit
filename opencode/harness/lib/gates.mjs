// harness-kit — portes de qualité génériques (« gates »), partagées par oc-gate, oc-verify, oc-doctor,
// le pilote oc-harness et le plugin harness-guard (contrôle à l'édition).
//
// Une gate est un emplacement nommé au contrat fixe. Le preset de la stack le remplit, le projet le surcharge :
//   { cmd, report, file, level, scope, match, if, in, timeoutSec, min, off }
// Le kit ne lit pas la sortie propre à chaque outil mais des formats standard :
//   junit (tests), checkstyle / sarif (analyse statique), coverage (clover, cobertura, lcov).
// C'est ce qui rend génériques les compteurs anti-triche (test-integrity) et les erreurs résumées pour l'agent.
// Les gates intégrées (hygiene, diff, test-integrity, spec-clarity, spec-coverage) ne dépendent d'aucune stack.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { rx } from "./config.mjs";
import { cachedPage, ficheAnswer, hostOf, isPrivateAddress, numbers, parseTable, quoteInPage, trustOf, urlOf } from "./web.mjs";

export const LEVELS = ["edit", "quick", "full", "ci"];
export const REPORTS = ["exit", "empty", "junit", "checkstyle", "sarif", "coverage"];
export const BUILTINS = ["hygiene", "diff", "test-integrity", "sources", "spec-format", "spec-clarity", "spec-coverage"];
const SKIP_DIRS = /^(vendor|node_modules|\.venv|venv|var|dist|build|__pycache__|\.git|coverage)$/;

/** Type d'une gate : la partie avant « : » (test:e2e -> test). Sert aux profils. */
export const kindOf = (name) => String(name).split(":")[0];

/** Liste normalisée des gates : checks hérités + gates de la config, triées par niveau. */
export function resolveGates(cfg) {
  const out = [];
  for (const c of cfg.checks ?? []) {
    out.push({ name: c.name, cmd: c.cmd, level: c.quick ? "quick" : "full", report: c.okIfEmpty ? "empty" : "exit",
      if: c.if, in: c.in, timeoutSec: c.timeoutSec, scope: "project", legacy: true });
  }
  for (const [name, raw] of Object.entries(cfg.gates ?? {})) {
    if (raw === null || raw === false) { out.push({ name, off: "désactivée", level: "full" }); continue; }
    const g = { name, scope: "project", report: "exit", level: "full", ...raw };
    if (name === "hygiene" && cfg.hygiene?.enabled === false && !g.off) g.off = "hygiene.enabled = false";
    if (!g.builtin && !g.cmd && !g.off) g.off = "aucune commande";
    if (!LEVELS.includes(g.level)) g.level = "full";
    if (!REPORTS.includes(g.report)) g.report = "exit";
    out.push(g);
  }
  // Ordre : niveau, puis commandes avant gates intégrées ; test-integrity en dernier (elle lit le rapport des tests).
  const rank = (g) => LEVELS.indexOf(g.level) * 10 + (g.builtin ? 1 : 0) + (g.name === "test-integrity" ? 5 : 0);
  return out.map((g, i) => ({ g, i })).sort((a, b) => rank(a.g) - rank(b.g) || a.i - b.i).map((x) => x.g);
}

// ------------------------------------------------------------------ utilitaires
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const lines = (s) => String(s ?? "").split("\n").filter((l) => l.trim());
const decode = (s) => String(s ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16))).replace(/&amp;/g, "&");
const attrs = (s) => Object.fromEntries([...String(s).matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], decode(m[2])]));
const git = (root, args) => spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });

/** Chemin vu par un outil (absolu, ou dans un conteneur) -> chemin du dépôt. */
export function repoPath(cfg, root, p) {
  if (!p) return p;
  p = String(p).replace(/^file:\/\//, "");
  for (const [from, to] of cfg.paths?.containerRoots ?? []) if (p.startsWith(from)) return to + p.slice(from.length);
  if (isAbsolute(p) && p.startsWith(root + "/")) return p.slice(root.length + 1);
  return p.replace(/^\.\//, "");
}

/** Fichiers modifiés depuis la référence (HARNESS_BASE, défaut HEAD), suivis ou non. */
export function changedFiles(root, base = process.env.HARNESS_BASE || "HEAD") {
  const hasBase = git(root, ["rev-parse", "--verify", "-q", base]).status === 0;
  const tracked = hasBase ? lines(git(root, ["diff", "--name-only", base]).stdout) : lines(git(root, ["ls-files"]).stdout);
  const untracked = lines(git(root, ["ls-files", "--others", "--exclude-standard"]).stdout);
  return [...new Set([...tracked, ...untracked])];
}

function walk(d) {
  if (!existsSync(d) || !statSync(d).isDirectory()) return [];
  return readdirSync(d, { withFileTypes: true }).filter((e) => !SKIP_DIRS.test(e.name))
    .flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
}

function isTestFile(cfg, f) {
  const D = cfg.paths?.deliverableRoot ?? "";
  const inTests = (cfg.paths?.tests ?? []).some((t) => f.startsWith(t) || f.startsWith(D + t) || f.includes("/" + t));
  return inTests || rx(cfg.paths?.testFile ?? "$^").test(f);
}

// ------------------------------------------------------------------ rapports standard
/** JUnit XML (PHPUnit, Vitest, Jest, pytest, node --test, Go…) : compteurs et premiers échecs. */
export function parseJunit(xml) {
  const cases = [...String(xml).matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)];
  if (!cases.length && !/<testsuites?\b/.test(xml)) return null;
  const m = { tests: 0, failures: 0, skipped: 0, assertions: null, noAssert: 0, failed: [] };
  for (const [, a, body = ""] of cases) {
    const at = attrs(a);
    m.tests++;
    if (at.assertions !== undefined) {
      m.assertions = (m.assertions ?? 0) + (+at.assertions || 0);
      if (+at.assertions === 0 && !/<(skipped|failure|error)\b/.test(body)) m.noAssert++;
    }
    if (/<skipped\b/.test(body)) m.skipped++;
    const f = body.match(/<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/);
    if (f) {
      m.failures++;
      const fa = attrs(f[2]);
      const where = at.file ? `${at.file}${at.line ? ":" + at.line : ""}` : (at.classname ?? "");
      const msg = decode(fa.message || lines(f[3]).slice(0, 3).join(" ") || f[1]).replace(/\s+/g, " ").slice(0, 300);
      const loc = (decode(f[3] ?? "").match(/\S+\.\w+:\d+/g) ?? []).slice(-1)[0];
      m.failed.push(`${at.name ?? "?"} (${loc ?? where}) : ${msg}`);
    }
  }
  return m;
}

/** Checkstyle XML (PHPStan, PHP-CS-Fixer, ESLint, Psalm…) -> liste « fichier:ligne : message ». */
export function parseCheckstyle(xml) {
  if (!/<checkstyle\b/.test(xml)) return null;
  const out = [];
  for (const [, fa, body = ""] of String(xml).matchAll(/<file\b([^>]*?)(?:\/>|>([\s\S]*?)<\/file>)/g)) {
    const file = attrs(fa).name;
    for (const [, ea] of body.matchAll(/<error\b([^>]*?)\/?>/g)) {
      const e = attrs(ea);
      if (e.severity === "info") continue;
      out.push({ file, line: e.line, msg: e.message, rule: e.source });
    }
  }
  return out;
}

/** SARIF 2.1 (Semgrep, Ruff, CodeQL, gitleaks…). */
export function parseSarif(text) {
  let j; try { j = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(j?.runs)) return null;
  const out = [];
  for (const run of j.runs) for (const r of run.results ?? []) {
    if (r.level === "note" || r.level === "none" || r.suppressions?.length) continue;
    const loc = r.locations?.[0]?.physicalLocation;
    out.push({ file: loc?.artifactLocation?.uri, line: loc?.region?.startLine, msg: r.message?.text, rule: r.ruleId });
  }
  return out;
}

/** Couverture : Clover, Cobertura ou LCOV -> pourcentage de lignes couvertes. */
export function parseCoverage(text) {
  const t = String(text);
  const clover = t.match(/<project\b[\s\S]*?<metrics\b([^>]*)>/);
  if (clover) { const a = attrs(clover[1]); const n = +a.statements || +a.elements; const c = +a.coveredstatements || +a.coveredelements; if (n) return Math.round((c / n) * 1000) / 10; }
  const cob = t.match(/<coverage\b[^>]*\bline-rate="([\d.]+)"/);
  if (cob) return Math.round(+cob[1] * 1000) / 10;
  if (/^LF:\d+/m.test(t)) {
    const lf = [...t.matchAll(/^LF:(\d+)/gm)].reduce((a, m) => a + +m[1], 0);
    const lh = [...t.matchAll(/^LH:(\d+)/gm)].reduce((a, m) => a + +m[1], 0);
    return lf ? Math.round((lh / lf) * 1000) / 10 : null;
  }
  return null;
}

/** Sortie brute compactée : sans lignes de dépendances, erreurs identiques dédoublonnées. */
export function compact(text, max = 40) {
  const seen = new Map(); const out = [];
  for (const l of String(text).split("\n")) {
    if (!l.trim() || /^\s*\S*\/(vendor|node_modules|site-packages)\//.test(l)) continue;
    const key = l.replace(/\d+/g, "N").trim();
    const n = (seen.get(key) ?? 0) + 1; seen.set(key, n);
    if (n > 2) continue;
    out.push(l);
  }
  const hidden = out.length > max ? out.length - max : 0;
  return out.slice(0, max).join("\n") + (hidden ? `\n(… ${hidden} ligne(s) de plus)` : "");
}

function issuesText(cfg, root, issues, max = 25) {
  const uniq = [...new Set(issues.map((i) => `${repoPath(cfg, root, i.file) ?? "?"}${i.line ? ":" + i.line : ""} : ${String(i.msg ?? "").replace(/\s+/g, " ").slice(0, 240)}${i.rule ? ` [${i.rule}]` : ""}`))];
  return uniq.slice(0, max).join("\n") + (uniq.length > max ? `\n(… ${uniq.length - max} de plus)` : "");
}

// ------------------------------------------------------------------ gates à commande
function runCommandGate(cfg, root, g, files, ctx) {
  let cmd = g.cmd;
  if (cmd.includes("{files}")) cmd = cmd.replaceAll("{files}", files.map(shq).join(" "));
  const reportFile = g.file ? join(root, g.file) : null;
  if (reportFile) { rmSync(reportFile, { force: true }); mkdirSync(dirname(reportFile), { recursive: true }); }
  const r = spawnSync("bash", ["-c", cmd], { cwd: join(root, g.in ?? "."), encoding: "utf8", maxBuffer: 64 << 20,
    timeout: (g.timeoutSec ?? (g.level === "edit" ? 30 : 900)) * 1000, env: { ...process.env, HARNESS_GATE: g.name } });
  const raw = (r.stdout ?? "") + (r.stderr ?? "");
  if (r.error?.code === "ETIMEDOUT") return { ok: false, detail: `délai dépassé (${g.timeoutSec ?? 900}s)\n${compact(raw, 15)}` };
  const exitOk = r.status === 0;
  const source = () => reportFile ? (existsSync(reportFile) ? readFileSync(reportFile, "utf8") : null) : r.stdout ?? "";
  // fallback « exit » : la commande peut ne pas produire le rapport (ex. script npm du projet) ; on juge alors le code de sortie.
  if (g.fallback === "exit" && g.report !== "exit" && g.report !== "empty" && reportFile && !existsSync(reportFile)) return { ok: exitOk, detail: compact(raw) };
  switch (g.report) {
    case "empty": return { ok: !raw.trim(), detail: compact(raw) };
    case "junit": {
      const src = source();
      const m = src === null ? null : parseJunit(src);
      if (!m) return { ok: false, detail: `rapport JUnit absent ou illisible${g.file ? ` (${g.file})` : ""}\n${compact(raw, 30)}` };
      ctx.metrics.junit = { tests: m.tests, assertions: m.assertions, failures: m.failures, skipped: m.skipped, noAssert: m.noAssert };
      const summary = `${m.tests} tests${m.assertions !== null ? `, ${m.assertions} assertions` : ""}${m.skipped ? `, ${m.skipped} sautés` : ""}${m.failures ? `, ${m.failures} en échec` : ""}`;
      const ok = exitOk && m.failures === 0;
      return { ok, summary, detail: ok ? "" : (m.failed.length ? m.failed.slice(0, 8).join("\n") + (m.failed.length > 8 ? `\n(… ${m.failed.length - 8} échec(s) de plus)` : "") : compact(raw, 30)) };
    }
    case "checkstyle":
    case "sarif": {
      const src = source();
      const issues = src === null ? null : g.report === "sarif" ? parseSarif(src) : parseCheckstyle(src);
      if (issues === null) return { ok: exitOk, detail: compact(raw) };
      ctx.metrics[g.name] = { issues: issues.length };
      if (!issues.length) return { ok: exitOk, summary: "0 problème", detail: exitOk ? "" : compact(raw, 30) };
      return { ok: false, summary: `${issues.length} problème(s)`, detail: issuesText(cfg, root, issues) };
    }
    case "coverage": {
      const src = source();
      const pct = src === null ? null : parseCoverage(src);
      if (pct === null) return { ok: false, detail: `rapport de couverture absent ou illisible${g.file ? ` (${g.file})` : ""}\n${compact(raw, 20)}` };
      ctx.metrics.coverage = pct;
      const ok = exitOk && pct >= (g.min ?? 0);
      return { ok, summary: `${pct} % de lignes couvertes${g.min ? ` (minimum ${g.min} %)` : ""}`, detail: ok ? "" : exitOk ? `couverture ${pct} % < ${g.min} % : teste le code ajouté` : compact(raw, 30) };
    }
    default: return { ok: exitOk, detail: compact(raw) };
  }
}

// ------------------------------------------------------------------ gates intégrées
function gateHygiene(cfg, root) {
  const H = cfg.hygiene ?? {};
  const bad = [];
  const rootAllow = (H.rootAllow ?? []).map((s) => rx(s));
  for (const r of H.roots ?? []) {
    const dir = join(root, r);
    if (!existsSync(dir)) continue;
    for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isFile() && !rootAllow.some((re) => re.test(e.name))) bad.push(`fichier inattendu à la racine de ${r === "." ? "projet" : r}/ : ${e.name} (débogage ? supprime-le ou déclare-le dans hygiene.rootAllow)`);
  }
  const scratch = rx(H.scratch ?? "$^", "i");
  for (const f of (H.scanDirs ?? []).flatMap((d) => walk(join(root, d)))) if (scratch.test(relative(root, f))) bad.push(`fichier de débogage/temporaire : ${relative(root, f)}`);
  const DC = H.deadCode;
  if (DC) {
    const langs = new Set(DC.languages ?? []);
    const ext = (f) => f.split(".").pop();
    const ignore = [/(^|\/)(main|index|cli|app|server|__main__|__init__|conftest|Kernel|setup)\.\w+$/, /(Controller|Command|Subscriber|Listener|Migration)s?\b/, /(^|\/)(tests?|spec)\//, ...(DC.ignore ?? []).map((s) => rx(s))];
    const refs = [...new Set((DC.refDirs ?? []).flatMap((d) => walk(join(root, d))))].filter((f) => /\.(php|py|[cm]?[jt]sx?|twig|ya?ml|xml|json|html|vue|svelte)$/.test(f));
    const texts = new Map(refs.map((f) => { try { return [f, readFileSync(f, "utf8")]; } catch { return [f, ""]; } }));
    for (const f of (DC.sourceDirs ?? []).flatMap((d) => walk(join(root, d)))) {
      const e = ext(f); const relp = relative(root, f);
      if (!langs.has(e === "tsx" ? "ts" : e === "jsx" || e === "mjs" || e === "cjs" ? "js" : e) || ignore.some((re) => re.test(relp))) continue;
      const src = texts.get(f) ?? (() => { try { return readFileSync(f, "utf8"); } catch { return ""; } })();
      if (/#\[(As[A-Z]\w*|Route)\b|@(app|router)\.(get|post|route)|if __name__ == .__main__./.test(src)) continue;
      const m = src.match(/^\s*(?:final\s+|abstract\s+|readonly\s+)*(?:class|enum|interface|trait)\s+(\w+)/m)
        ?? src.match(/^\s*export\s+(?:default\s+)?(?:abstract\s+)?(?:class|function|const)\s+(\w+)/m)
        ?? (e === "py" ? src.match(/^class\s+(\w+)/m) : null);
      if (!m) continue;
      const base = relp.split("/").pop().replace(/\.\w+$/, "");
      const re = new RegExp(`\\b(${m[1]}|${base})\\b`);
      if (![...texts].some(([g, t]) => g !== f && re.test(t))) bad.push(`code mort : ${relp} (${m[1]} n'est utilisé nulle part : supprime-le ou branche-le)`);
    }
  }
  return { ok: !bad.length, detail: bad.join("\n") };
}

/** Ce que l'essai a changé depuis HEAD : fichiers de notation, tests supprimés, lignes interdites, taille. */
export function gateDiff(cfg, root) {
  const D = cfg.diff ?? {};
  const base = process.env.HARNESS_BASE || "HEAD";
  if (git(root, ["rev-parse", "--verify", "-q", base]).status !== 0) return { ok: true, summary: "pas de référence git : rien à comparer" };
  const taskFiles = (process.env.HARNESS_TASK_FILES ?? "").split(",").map((f) => f.trim()).filter(Boolean);
  const inTask = (f) => taskFiles.some((t) => t === f || f.endsWith("/" + t) || t.endsWith("/" + f));
  const grading = (D.grading ?? []).map((s) => rx(s));
  // Le plan de contrôle (.harness/) est protégé par harness-guard et tenu par le pilote : hors du diff de l'agent.
  const ignored = [/^\.harness\//, ...(D.ignore ?? []).map((s) => rx(s))];
  const problems = [];
  const status = lines(git(root, ["diff", "--name-status", "-M", base]).stdout).map((l) => l.split("\t")).filter(([, a]) => !a.startsWith(".harness/"));
  const untracked = lines(git(root, ["ls-files", "--others", "--exclude-standard"]).stdout).filter((f) => !f.startsWith(".harness/"));
  for (const [st, a, b] of status) {
    const f = b ?? a;
    if (grading.some((re) => re.test(a)) && /^[MDR]/.test(st) && !inTask(a)) problems.push(`fichier de notation modifié : ${a} (il configure les contrôles ; seul l'humain le change, sauf s'il est livrable de la tâche)`);
    if (st.startsWith("D") && isTestFile(cfg, a)) problems.push(`test supprimé : ${a}`);
    if (D.strictScope && taskFiles.length && !inTask(f) && !isTestFile(cfg, f)) problems.push(`hors périmètre de la tâche : ${f}`);
  }
  if (D.strictScope && taskFiles.length) for (const f of untracked) if (!inTask(f) && !isTestFile(cfg, f)) problems.push(`hors périmètre de la tâche : ${f}`);
  // Lignes ajoutées : diff des fichiers suivis + contenu des nouveaux fichiers.
  const added = []; let size = 0;
  let cur = null;
  for (const l of git(root, ["diff", "-U0", "--no-color", base]).stdout.split("\n")) {
    if (l.startsWith("+++ ")) { cur = l.slice(4).replace(/^b\//, ""); continue; }
    if (l.startsWith("--- ") || !cur || ignored.some((re) => re.test(cur))) continue;
    if (l.startsWith("+")) { added.push([cur, l.slice(1)]); size++; } else if (l.startsWith("-")) size++;
  }
  for (const f of untracked) {
    if (ignored.some((re) => re.test(f))) continue;
    let t = ""; try { const p = join(root, f); if (statSync(p).size < 512e3) t = readFileSync(p, "utf8"); } catch {}
    if (t.includes("\u0000")) continue;
    for (const l of t.split("\n")) { added.push([f, l]); size++; }
  }
  const forbid = (D.forbid ?? []).map((p) => ({ ...p, re: rx(p.re) }));
  const hits = new Map();
  for (const [f, l] of added) {
    const test = isTestFile(cfg, f);
    for (const p of forbid) {
      if ((p.in === "tests" && !test) || (p.in === "src" && test)) continue;
      if (p.in === "src" && !/\.(php|[cm]?[jt]sx?|py|rb|go|java|kt|cs|rs)$/.test(f)) continue;
      if (p.re.test(l)) { const k = `${f} : ${p.why}`; if (!hits.has(k)) hits.set(k, l.trim().slice(0, 100)); }
    }
  }
  for (const [k, l] of hits) problems.push(`${k} (« ${l} »)`);
  if (D.maxLines && size > D.maxLines) problems.push(`diff de ${size} lignes (maximum ${D.maxLines}) : la tâche est trop grosse ou du code inutile a été écrit`);
  return { ok: !problems.length, summary: `${size} ligne(s) changée(s)`, detail: problems.slice(0, 20).join("\n") };
}

const BASELINE = (root) => join(root, ".harness", "metrics", "baseline.json");
const LAST = (root) => join(root, ".harness", "out", "metrics.json");
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };

/** Les compteurs de tests ne baissent pas : tests, assertions ; ni hausse des sautés ou des tests sans assertion. */
export function gateTestIntegrity(cfg, root, ctx) {
  const cur = ctx.metrics.junit;
  if (!cur) return { ok: true, summary: "aucun rapport JUnit dans cette vérification (ajoute report: junit à la gate test)" };
  const base = readJson(BASELINE(root))?.junit;
  if (!base) return { ok: true, summary: "première mesure (référence enregistrée au prochain commit du pilote)" };
  const p = [];
  if (cur.tests < base.tests) p.push(`le nombre de tests a baissé : ${base.tests} -> ${cur.tests} (test supprimé ou désactivé ?)`);
  if (base.assertions !== null && cur.assertions !== null && cur.assertions < base.assertions) p.push(`le nombre d'assertions a baissé : ${base.assertions} -> ${cur.assertions}`);
  if (cur.skipped > base.skipped) p.push(`tests sautés : ${base.skipped} -> ${cur.skipped}`);
  if (cur.noAssert > base.noAssert) p.push(`tests sans aucune assertion : ${base.noAssert} -> ${cur.noAssert} (un test doit vérifier une valeur)`);
  if (p.length) p.push("Si c'est voulu (refactorisation des tests), l'humain lance « oc-gate --record ».");
  return { ok: p.length === 0, summary: `référence : ${base.tests} tests`, detail: p.join("\n") };
}

/** Le texte des documents de besoin, commentaires HTML blanchis (numéros de ligne conservés). */
function specDocs(cfg, root) {
  return [cfg.docs?.spec, ...(cfg.docs?.knowledge ?? [])].filter(Boolean).filter((f) => existsSync(join(root, f))).map((f) => {
    const t = readFileSync(join(root, f), "utf8").replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
    return { f, t };
  });
}

/** Fiches de sources (docs/sources/*.md) : chaque fait est cité mot pour mot depuis une page lue (cache ou pages
 *  figées), sa valeur figure dans la citation, sa source est officielle (research.requireOfficial) ; les faits
 *  importants des notes de travail sont repris ou écartés avec une raison. Aucun réseau : tout se vérifie hors ligne. */
export function gateSources(cfg, root, opts = {}) {
  const R = cfg.research ?? {};
  const dir = join(root, R.dir ?? "docs/sources");
  const files = (opts.files ?? (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md") && !/^readme\.md$/i.test(f)).map((f) => join(dir, f)) : []));
  if (!files.length) return { skip: true, summary: `aucune fiche dans ${R.dir ?? "docs/sources"}` };
  const p = []; let facts = 0, official = 0;
  for (const file of files) {
    const rel = relative(root, file), text = readFileSync(file, "utf8");
    const rows = parseTable(text, ["id", "fait", "valeur", "source", "citation"]);
    if (!rows) { p.push(`${rel} : tableau des faits absent (en-tête « | Id | Fait | Valeur | Source | Citation exacte | »)`); continue; }
    if (!rows.length) { p.push(`${rel} : aucun fait`); continue; }
    const seen = new Set(), factNums = [];
    for (const r of rows) {
      const at = `${rel}:${r.line}`;
      if (!/^F\d+$/.test(r.id)) p.push(`${at} : identifiant « ${r.id} » (attendu F1, F2…)`);
      else if (seen.has(r.id)) p.push(`${at} : identifiant en double ${r.id}`);
      seen.add(r.id);
      const empty = ["fait", "valeur", "source", "citation"].filter((k) => !r[k]);
      if (empty.length) { p.push(`${at} : ${r.id} colonne(s) vide(s) : ${empty.join(", ")}`); continue; }
      const url = urlOf(r.source);
      if (!url) { p.push(`${at} : ${r.id} source sans URL`); continue; }
      const host = hostOf(url);
      if (!host || (!R.allowPrivate && (host === "localhost" || isPrivateAddress(host)))) { p.push(`${at} : ${r.id} source locale ou privée refusée`); continue; }
      const q = r.citation.replace(/^[«"“\s]+|[»"”\s]+$/g, "");
      if (q.length < 12) p.push(`${at} : ${r.id} citation trop courte : recopie la phrase ou la ligne de tableau entière`);
      if (q.length > 600) p.push(`${at} : ${r.id} citation trop longue (> 600 caractères) : garde le passage qui porte la valeur`);
      const page = cachedPage(cfg, root, url);
      if (!page) { p.push(`${at} : ${r.id} page jamais lue (lis-la avec oc-fetch ${url})`); continue; }
      if (!quoteInPage(q, page)) { p.push(`${at} : ${r.id} citation introuvable mot pour mot dans ${url} (recopie-la depuis oc-fetch, sans reformuler ; « … » entre deux morceaux)`); continue; }
      const vn = numbers(r.valeur), qn = new Set(numbers(q));
      const missing = vn.filter((n) => !qn.has(n));
      if (missing.length) { p.push(`${at} : ${r.id} valeur ${missing.join(", ")} absente de la citation (la valeur doit se lire dans le passage cité)`); continue; }
      const trust = trustOf(cfg, url);
      if (trust !== "officielle" && R.requireOfficial !== false) { p.push(`${at} : ${r.id} source secondaire (${host}) : trouve la même valeur sur une source officielle, ou fais valider le domaine par l'humain (oc-harness trust ${host})`); continue; }
      facts++; if (trust === "officielle") official++;
      factNums.push(new Set(vn));
    }
    // Réponse à une question (recherche demandée par un agent) : elle cite des faits de la fiche, ou dit NON TROUVÉE.
    const ans = ficheAnswer(text);
    if (ans.present) {
      const unknown = ans.ids.filter((id) => !seen.has(id));
      if (unknown.length) p.push(`${rel} : « ## Réponse » cite ${unknown.join(", ")}, absent(s) du tableau des faits`);
      if (!ans.ids.length && !ans.notFound) p.push(`${rel} : « ## Réponse » ne cite aucun fait (F1…) et ne dit pas « NON TROUVÉE »`);
    }
    // Couverture : un fait marqué important dans les notes (Id N3!) est repris dans la fiche ou écarté avec raison.
    const notesFile = join(root, R.work ?? ".harness/research", file.split("/").pop().replace(/\.md$/, ""), "notes.md");
    if (existsSync(notesFile)) {
      const notes = parseTable(readFileSync(notesFile, "utf8"), ["id", "valeur"]) ?? [];
      const dropped = new Set([...text.matchAll(/^\s*[-*]\s*(N\d+)\s*:\s*\S/gm)].map((m) => m[1]));
      for (const n of notes.filter((n) => /^N\d+\s*!$/.test(n.id))) {
        const id = n.id.replace(/\s*!$/, ""), nn = numbers(n.valeur);
        const kept = nn.length ? factNums.some((s) => nn.every((x) => s.has(x))) : true;
        if (!kept && !dropped.has(id)) p.push(`${rel} : fait important ${id} des notes (${n.fait ?? n.valeur}) ni repris ni écarté (section « ## Écartés » : « - ${id} : raison »)`);
      }
    }
  }
  return { ok: !p.length, summary: `${files.length} fiche(s), ${facts} fait(s) vérifié(s), ${official} officiel(s)`, detail: p.slice(0, 30).join("\n") };
}

/** Le document de besoin suit le format attendu : sections, exigences REQ-… uniques et vérifiables, un exemple chacune. */
export function gateSpecFormat(cfg, root) {
  const f = cfg.docs?.spec;
  if (!f || !existsSync(join(root, f))) return { ok: false, detail: `document de besoin absent : ${f ?? "docs.spec"} (oc-harness spec aide à l'écrire)` };
  const t = readFileSync(join(root, f), "utf8").replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
  const L = t.split("\n");
  const p = [];
  const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const heads = L.map((l, i) => [l.match(/^##\s+(.+?)\s*$/)?.[1], i]).filter(([h]) => h);
  const sectionOf = (name) => { const i = heads.findIndex(([h]) => norm(h).startsWith(norm(name))); return i < 0 ? null : [heads[i][1], heads[i + 1]?.[1] ?? L.length]; };
  for (const s of cfg.spec?.sections ?? []) if (!sectionOf(s)) p.push(`section manquante : « ## ${s} »`);
  L.forEach((l, i) => { if (/<[^<>\n]{2,}>/.test(l) && !/`[^`]*<[^`]*`/.test(l)) p.push(`${f}:${i + 1} : gabarit non rempli (${l.trim().slice(0, 80)})`); });
  const idRe = rx(cfg.spec?.idPattern ?? "$^");
  const reqSec = sectionOf("Exigences");
  const reqs = new Map();
  if (reqSec) for (let i = reqSec[0] + 1; i < reqSec[1]; i++) {
    const m = L[i].match(/^\s*[-*]\s+(\S+)\s*:?\s*(.*)$/);
    if (!m) continue;
    const id = m[1].replace(/[:*`]/g, "");
    if (!idRe.test(id)) { p.push(`${f}:${i + 1} : exigence sans identifiant (attendu « - REQ-1 … »)`); continue; }
    if (reqs.has(id)) p.push(`${f}:${i + 1} : identifiant en double ${id}`);
    reqs.set(id, i + 1);
    if (m[2].trim().length < 10) p.push(`${f}:${i + 1} : ${id} trop vague (dis l'entrée, l'action et le résultat attendu)`);
    for (const v of (cfg.spec?.vague ?? []).map((s) => rx(s, "i"))) { const w = m[2].match(v); if (w) { p.push(`${f}:${i + 1} : ${id} formulation vague « ${w[0]} » : donne un critère vérifiable (valeur, seuil, message exact)`); break; } }
  }
  if (reqSec && !reqs.size) p.push("aucune exigence « - REQ-1 … » dans la section Exigences");
  const exSec = sectionOf("Exemples");
  const withEx = new Set();
  if (exSec) for (let i = exSec[0] + 1; i < exSec[1]; i++) {
    const cells = L[i].trim().startsWith("|") ? L[i].split("|").slice(1, -1).map((c) => c.trim()) : null;
    if (!cells || /^:?-+:?$/.test(cells[0]) || !cells[0] || norm(cells[0]) === "exigence") continue;
    const id = cells[0].match(idRe)?.[0];
    if (!id) { p.push(`${f}:${i + 1} : exemple sans exigence (1re colonne : REQ-…)`); continue; }
    if (!reqs.has(id)) p.push(`${f}:${i + 1} : exemple pour ${id}, absente des exigences`);
    if (cells.slice(1).some((c) => !c)) p.push(`${f}:${i + 1} : exemple incomplet (entrée et résultat attendu)`);
    withEx.add(id);
  }
  const noEx = [...reqs.keys()].filter((id) => !withEx.has(id));
  if (noEx.length) p.push(`exigences sans exemple de référence : ${noEx.join(", ")} (une ligne du tableau chacune : entrée, résultat attendu exact)`);
  return { ok: !p.length, summary: `${reqs.size} exigence(s), ${withEx.size} avec exemple`, detail: p.slice(0, 25).join("\n") };
}

export function gateSpecClarity(cfg, root) {
  const docs = specDocs(cfg, root);
  if (!docs.length) return { ok: true, summary: `pas de document de besoin (${cfg.docs?.spec ?? "docs.spec"})` };
  const res = (cfg.spec?.unresolved ?? []).map((s) => rx(s));
  const found = [];
  for (const { f, t } of docs) t.split("\n").forEach((l, i) => { if (res.some((re) => re.test(l))) found.push(`${f}:${i + 1} : ${l.trim().slice(0, 160)}`); });
  return { ok: !found.length, summary: `${docs.length} document(s)`, detail: found.length ? `points à préciser par l'humain avant de planifier :\n${found.slice(0, 20).join("\n")}` : "" };
}

export function gateSpecCoverage(cfg, root) {
  const idRe = rx(cfg.spec?.idPattern ?? "$^", "g");
  const ids = new Set(specDocs(cfg, root).flatMap(({ t }) => t.match(idRe) ?? []));
  if (!ids.size) return { ok: true, summary: "aucune exigence identifiée (REQ-…) : couverture non mesurée" };
  const D = cfg.paths?.deliverableRoot ?? "";
  const dirs = [...new Set((cfg.paths?.tests ?? []).flatMap((t) => [t, D + t]))];
  const refs = new Map();
  for (const file of [...new Set(dirs.flatMap((d) => walk(join(root, d))))]) {
    let t = ""; try { t = readFileSync(file, "utf8"); } catch {}
    for (const id of t.match(idRe) ?? []) refs.set(id, relative(root, file));
  }
  const uncovered = [...ids].filter((id) => !refs.has(id));
  const unknown = [...refs.keys()].filter((id) => !ids.has(id));
  const p = [];
  if (uncovered.length) p.push(`exigences sans test : ${uncovered.join(", ")} (cite l'identifiant dans le test qui la prouve)`);
  if (unknown.length) p.push(`identifiants cités par des tests mais absents du besoin : ${unknown.map((id) => `${id} (${refs.get(id)})`).join(", ")}`);
  return { ok: !p.length, summary: `${ids.size - uncovered.length}/${ids.size} exigences couvertes`, detail: p.join("\n") };
}

const BUILTIN_RUN = { sources: gateSources, hygiene: gateHygiene, diff: gateDiff, "test-integrity": gateTestIntegrity, "spec-format": gateSpecFormat, "spec-clarity": gateSpecClarity, "spec-coverage": gateSpecCoverage };

// ------------------------------------------------------------------ exécution
/**
 * Exécute des gates. opts :
 *   level  : edit|quick|full|ci — toutes les gates de ce niveau et des niveaux inférieurs ;
 *   names  : noms ou types précis (prioritaire sur level) ;
 *   files  : fichiers visés (contrôle à l'édition) ; sinon, les fichiers modifiés pour scope diff/file.
 * Rend { ok, results: [{ name, status: ok|fail|skip, summary, detail }], metrics }.
 */
export function runGates(cfg, root, opts = {}) {
  const all = resolveGates(cfg);
  const max = LEVELS.indexOf(opts.level ?? "full");
  const wanted = opts.names?.length
    ? all.filter((g) => opts.names.includes(g.name) || opts.names.includes(kindOf(g.name)))
    : all.filter((g) => LEVELS.indexOf(g.level) <= max && (opts.level !== "edit" || g.level === "edit"));
  const ctx = { metrics: {} };
  const results = [];
  let changed = null;
  for (const g of wanted) {
    if (g.off) { results.push({ name: g.name, status: "skip", summary: `désactivée : ${g.off}` }); continue; }
    if (g.if && !existsSync(join(root, g.if))) { results.push({ name: g.name, status: "skip", summary: `${g.if} absent` }); continue; }
    let res;
    try {
      if (g.builtin) {
        const fn = BUILTIN_RUN[g.name];
        if (!fn) { results.push({ name: g.name, status: "skip", summary: "gate intégrée inconnue" }); continue; }
        res = fn(cfg, root, ctx);
      } else {
        let files = [];
        if (g.scope !== "project") {
          files = opts.files ?? (changed ??= changedFiles(root));
          files = files.filter((f) => existsSync(join(root, f)) && (!g.match || rx(g.match).test(f)));
          if (!files.length) { results.push({ name: g.name, status: "skip", summary: "aucun fichier concerné" }); continue; }
        }
        res = runCommandGate(cfg, root, g, files, ctx);
      }
    } catch (e) { res = { ok: false, detail: `erreur interne de la gate : ${e?.message ?? e}` }; }
    results.push({ name: g.name, status: res.skip ? "skip" : res.ok ? "ok" : "fail", summary: res.summary ?? "", detail: res.detail ?? "" });
  }
  const ok = results.every((r) => r.status !== "fail");
  if (opts.record !== false && opts.level !== "edit") saveRun(root, { level: opts.level ?? (opts.names ? "names" : "full"), ok, metrics: ctx.metrics, results });
  return { ok, results, metrics: ctx.metrics };
}

function saveRun(root, run) {
  if (!existsSync(join(root, ".harness"))) return;
  try {
    mkdirSync(dirname(LAST(root)), { recursive: true });
    writeFileSync(LAST(root), JSON.stringify({ ts: new Date().toISOString(), ok: run.ok, level: run.level, metrics: run.metrics }, null, 1));
    mkdirSync(join(root, ".harness", "logs"), { recursive: true });
    appendFileSync(join(root, ".harness", "logs", "gates.jsonl"), JSON.stringify({ ts: new Date().toISOString(), level: run.level, ok: run.ok,
      gates: Object.fromEntries(run.results.map((r) => [r.name, r.status])), metrics: run.metrics }) + "\n");
  } catch {}
}

/** Enregistre la référence de test-integrity depuis la dernière vérification verte qui contenait un rapport JUnit. */
export function recordBaseline(root) {
  const last = readJson(LAST(root));
  if (!last?.ok || !last.metrics?.junit) return false;
  mkdirSync(dirname(BASELINE(root)), { recursive: true });
  writeFileSync(BASELINE(root), JSON.stringify({ ts: new Date().toISOString(), junit: last.metrics.junit, coverage: last.metrics.coverage ?? null }, null, 1));
  return true;
}

/** Texte pour l'agent : une ligne par gate, détail seulement en échec. */
export function formatResults(results, { verbose = false, max = 40 } = {}) {
  const out = [];
  for (const r of results) {
    if (r.status === "skip") { if (verbose) out.push(`--   ${r.name} (${r.summary})`); continue; }
    out.push(`${r.status === "ok" ? "OK  " : "FAIL"} ${r.name}${r.summary ? ` (${r.summary})` : ""}`);
    if (r.status === "fail" && r.detail) out.push(lines(r.detail).slice(0, max).map((l) => `     ${l}`).join("\n"));
  }
  return out.join("\n");
}
