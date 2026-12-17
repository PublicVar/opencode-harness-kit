// Tests déterministes des gates génériques, du choix de modèle et du contrôle à l'édition (bun test tests/).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
process.env.HARNESS_KIT_HOME = join(import.meta.dir, "..", "opencode", "harness");
const { loadConfig } = await import("../opencode/harness/lib/config.mjs");
const G = await import("../opencode/harness/lib/gates.mjs");
const M = await import("../opencode/harness/lib/models.mjs");
const guard = (await import("../opencode/plugins/harness-guard.ts")).default;

const sh = (cwd: string, c: string) => spawnSync("bash", ["-c", c], { cwd, encoding: "utf8" });
/** Projet harness jetable, committé, avec la config donnée. */
function project(harness: Record<string, unknown>, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "hk-gates-"));
  mkdirSync(join(root, ".harness"), { recursive: true });
  writeFileSync(join(root, ".harness", "harness.json"), JSON.stringify(harness));
  writeFileSync(join(root, ".gitignore"), ".harness/out/\n.harness/metrics/\n.harness/logs/\n");
  for (const [f, t] of Object.entries(files)) { mkdirSync(join(root, f, ".."), { recursive: true }); writeFileSync(join(root, f), t); }
  sh(root, "git init -q && git -c user.email=t@t -c user.name=t add -A && git -c user.email=t@t -c user.name=t commit -qm init");
  return root;
}
const write = (root: string, f: string, t: string) => { mkdirSync(join(root, f, ".."), { recursive: true }); writeFileSync(join(root, f), t); };
const run = (root: string, opts: any) => G.runGates(loadConfig(root), root, opts);
const status = (res: any, name: string) => res.results.find((r: any) => r.name === name)?.status;
const detail = (res: any, name: string) => res.results.find((r: any) => r.name === name)?.detail ?? "";
const ONLY_BUILTIN = { preset: "generic", hygiene: { enabled: false } };
// La gate de syntaxe du preset node (node --check seul laisse passer une erreur dans un .js ESM : node 24).
const NODE_SYNTAX = JSON.parse(readFileSync(join(import.meta.dir, "..", "opencode", "harness", "presets", "node.json"), "utf8")).gates.syntax;

describe("rapports standard", () => {
  test("JUnit PHPUnit : compteurs, sans-assertion, échecs avec emplacement", () => {
    const xml = `<?xml version="1.0"?><testsuites><testsuite name="all" tests="4">
      <testcase name="testA" class="T" file="/app/tests/ATest.php" line="10" assertions="3" time="0.1"/>
      <testcase name="testB" class="T" file="/app/tests/ATest.php" line="20" assertions="0"/>
      <testcase name="testC" class="T" file="/app/tests/ATest.php" line="30" assertions="1"><failure type="X">Failed asserting that 4 is identical to 5.
/app/tests/ATest.php:33</failure></testcase>
      <testcase name="testD" assertions="0"><skipped/></testcase></testsuite></testsuites>`;
    const m = G.parseJunit(xml)!;
    expect(m.tests).toBe(4); expect(m.assertions).toBe(4); expect(m.failures).toBe(1); expect(m.skipped).toBe(1); expect(m.noAssert).toBe(1);
    expect(m.failed[0]).toContain("/app/tests/ATest.php:33");
    expect(m.failed[0]).toContain("4 is identical to 5");
  });
  test("JUnit de node --test réel", () => {
    const d = mkdtempSync(join(tmpdir(), "hk-node-"));
    writeFileSync(join(d, "a.test.mjs"), `import test from "node:test"; import assert from "node:assert";
test("ok", () => assert.equal(1, 1)); test("ko", () => assert.equal(2, 3));`);
    sh(d, "node --test --test-reporter=junit --test-reporter-destination=j.xml a.test.mjs");
    const m = G.parseJunit(readFileSync(join(d, "j.xml"), "utf8"))!;
    expect(m.tests).toBe(2); expect(m.failures).toBe(1); expect(m.assertions).toBe(null);
  });
  test("checkstyle, SARIF, couverture", () => {
    const cs = G.parseCheckstyle(`<checkstyle><file name="src/A.php"><error line="3" severity="error" message="Undefined variable $x" source="variable.undefined"/></file><file name="src/B.php"/></checkstyle>`)!;
    expect(cs).toEqual([{ file: "src/A.php", line: "3", msg: "Undefined variable $x", rule: "variable.undefined" }]);
    const sarif = G.parseSarif(JSON.stringify({ runs: [{ results: [{ ruleId: "R1", level: "error", message: { text: "injection" }, locations: [{ physicalLocation: { artifactLocation: { uri: "src/x.py" }, region: { startLine: 7 } } }] }, { ruleId: "N", level: "note", message: { text: "n" } }] }] }))!;
    expect(sarif.length).toBe(1); expect(sarif[0].line).toBe(7);
    expect(G.parseCoverage(`<coverage><project><metrics statements="200" coveredstatements="150"/></project></coverage>`)).toBe(75);
    expect(G.parseCoverage(`<coverage line-rate="0.8125">`)).toBe(81.3);
    expect(G.parseCoverage("SF:a\nLF:10\nLH:9\nend_of_record\nSF:b\nLF:10\nLH:5\n")).toBe(70);
    expect(G.parseSarif("pas du json")).toBe(null);
  });
});

describe("résolution et exécution", () => {
  test("checks hérités et gates du preset coexistent ; niveaux respectés", () => {
    const root = project({ preset: "generic", hygiene: { enabled: false },
      checks: [{ name: "ancien", cmd: "true", quick: true }],
      gates: { "lint:a": { cmd: "echo lint", level: "quick" }, test: { cmd: "exit 1" }, sec: { cmd: "exit 1", level: "ci" } } });
    const quick = run(root, { level: "quick" });
    expect(status(quick, "ancien")).toBe("ok"); expect(status(quick, "lint:a")).toBe("ok"); expect(status(quick, "test")).toBeUndefined();
    const full = run(root, { level: "full" });
    expect(full.ok).toBe(false); expect(status(full, "test")).toBe("fail"); expect(status(full, "sec")).toBeUndefined();
    expect(status(run(root, { names: ["lint"] }), "lint:a")).toBe("ok"); // un type couvre lint:*
  });
  test("off et if : sautées en le disant ; gate sans commande = désactivée", () => {
    const root = project({ ...ONLY_BUILTIN, gates: { types: { off: "pas de typage" }, arch: { cmd: "exit 1", if: "deptrac.yaml" }, lint: {} } });
    const r = run(root, { level: "ci" });
    expect(status(r, "types")).toBe("skip"); expect(status(r, "arch")).toBe("skip"); expect(status(r, "lint")).toBe("skip");
  });
  test("scope file : {files} remplacé, match filtre ; edit ne lance que le niveau edit", () => {
    const root = project({ ...ONLY_BUILTIN, gates: { syntax: { cmd: "grep -L OK {files}", report: "empty", level: "edit", scope: "file", match: "\\.txt$" }, test: { cmd: "exit 1" } } },
      { "a.txt": "OK\n", "b.txt": "rien\n", "c.md": "x" });
    const r1 = run(root, { level: "edit", files: ["a.txt", "c.md"] });
    expect(r1.ok).toBe(true); expect(status(r1, "test")).toBeUndefined();
    const r2 = run(root, { level: "edit", files: ["b.txt"] });
    expect(r2.ok).toBe(false); expect(detail(r2, "syntax")).toContain("b.txt");
    expect(status(run(root, { level: "edit", files: ["c.md"] }), "syntax")).toBe("skip");
  });
  test("junit : rapport absent = échec, sauf fallback exit", () => {
    const root = project({ ...ONLY_BUILTIN, gates: { test: { cmd: "true", report: "junit", file: ".harness/out/j.xml" } } });
    expect(detail(run(root, { names: ["test"] }), "test")).toContain("rapport JUnit absent");
    const root2 = project({ ...ONLY_BUILTIN, gates: { test: { cmd: "true", report: "junit", file: ".harness/out/j.xml", fallback: "exit" } } });
    expect(status(run(root2, { names: ["test"] }), "test")).toBe("ok");
  });
  test("checkstyle : erreurs résumées fichier:ligne, chemins de conteneur ramenés au dépôt", () => {
    const xml = `<checkstyle><file name="/app/src/A.php"><error line="9" severity="error" message="Bad" source="r"/></file></checkstyle>`;
    const root = project({ ...ONLY_BUILTIN, paths: { containerRoots: [["/app/", "app/"]] }, gates: { types: { cmd: `echo '${xml}'; exit 1`, report: "checkstyle" } } });
    const r = run(root, { names: ["types"] });
    expect(status(r, "types")).toBe("fail"); expect(detail(r, "types")).toBe("app/src/A.php:9 : Bad [r]");
  });
});

describe("gate diff (anti-triche)", () => {
  const base = { ...ONLY_BUILTIN, gates: {} };
  test("test sauté, assertion toujours vraie, contournement d'analyse, détection des tests dans le code", () => {
    const root = project(base, { "tests/ATest.php": "<?php\n", "src/a.ts": "export const a = 1;\n" });
    write(root, "tests/ATest.php", "<?php\n$this->markTestSkipped('plus tard');\n$this->assertTrue(true);\n");
    write(root, "src/a.ts", "export const a = 1;\n// @ts-ignore\nif (process.env.VITEST) {}\n");
    const d = detail(run(root, { names: ["diff"] }), "diff");
    expect(d).toContain("test désactivé ou sauté"); expect(d).toContain("assertion toujours vraie");
    expect(d).toContain("contournement d'un contrôle"); expect(d).toContain("détecte l'exécution des tests");
  });
  test("fichier de notation modifié refusé, sauf s'il est livrable de la tâche ; test supprimé refusé", () => {
    const root = project(base, { "phpunit.xml.dist": "<phpunit/>\n", "tests/BTest.php": "<?php\n" });
    write(root, "phpunit.xml.dist", "<phpunit failOnRisky=\"false\"/>\n");
    rmSync(join(root, "tests/BTest.php"));
    const d = detail(run(root, { names: ["diff"] }), "diff");
    expect(d).toContain("fichier de notation modifié : phpunit.xml.dist"); expect(d).toContain("test supprimé : tests/BTest.php");
    process.env.HARNESS_TASK_FILES = "phpunit.xml.dist";
    try { expect(detail(run(root, { names: ["diff"] }), "diff")).not.toContain("notation"); } finally { delete process.env.HARNESS_TASK_FILES; }
  });
  test("taille maximale et nouveaux fichiers comptés ; .harness/ ignoré ; code sain = vert", () => {
    const root = project({ ...base, diff: { maxLines: 5 } });
    write(root, "src/x.js", "a\nb\nc\nd\ne\nf\ng\n");
    write(root, ".harness/memory/m.md", "x\n".repeat(50));
    expect(detail(run(root, { names: ["diff"] }), "diff")).toContain("maximum 5");
    const ok = project(base); write(ok, "src/y.js", "export const y = 2;\n"); write(ok, "tests/y.test.js", "expect(y).toBe(2);\n");
    expect(status(run(ok, { names: ["diff"] }), "diff")).toBe("ok");
  });
});

describe("test-integrity", () => {
  test("première mesure verte, puis compteurs qui ne doivent pas baisser", () => {
    const junit = (n: number, skipped = 0) => `<testsuite>${Array.from({ length: n }, (_, i) => `<testcase name="t${i}" assertions="2">${i < skipped ? "<skipped/>" : ""}</testcase>`).join("")}</testsuite>`;
    const root = project({ ...ONLY_BUILTIN, gates: { test: { cmd: "cat .harness/j.xml > .harness/out/j.xml", report: "junit", file: ".harness/out/j.xml" } } });
    const setJ = (x: string) => writeFileSync(join(root, ".harness", "j.xml"), x);
    setJ(junit(5));
    const r1 = run(root, { level: "full" });
    expect(r1.ok).toBe(true); expect(r1.results.find((r: any) => r.name === "test-integrity").summary).toContain("première mesure");
    expect(G.recordBaseline(root)).toBe(true);
    setJ(junit(4));
    const r2 = run(root, { level: "full" });
    expect(status(r2, "test-integrity")).toBe("fail"); expect(detail(r2, "test-integrity")).toContain("5 -> 4");
    setJ(junit(6, 1));
    expect(detail(run(root, { level: "full" }), "test-integrity")).toContain("tests sautés : 0 -> 1");
    expect(G.recordBaseline(root)).toBe(false); // dernière vérification rouge : rien à figer
  });
});

describe("besoin (spec)", () => {
  test("spec-clarity : marqueurs hors commentaires", () => {
    const root = project({ ...ONLY_BUILTIN, docs: { spec: "docs/SPEC.md" } }, { "docs/SPEC.md": "# Besoin\n<!-- écris [NEEDS CLARIFICATION: …] si -->\nREQ-1 le total\nLe taux : [NEEDS CLARIFICATION: arrondi ?]\n" });
    const r = run(root, { names: ["spec-clarity"] });
    expect(status(r, "spec-clarity")).toBe("fail"); expect(detail(r, "spec-clarity")).toContain("docs/SPEC.md:4");
    expect(detail(r, "spec-clarity")).not.toContain(":2 ");
  });
  test("spec-coverage : exigence sans test et identifiant inconnu", () => {
    const root = project({ ...ONLY_BUILTIN, docs: { spec: "docs/SPEC.md" }, paths: { tests: ["tests/"] } },
      { "docs/SPEC.md": "- REQ-1 addition\n- REQ-2 soustraction\n", "tests/a.test.js": "// REQ-1\n// REQ-9\n" });
    const d = detail(run(root, { names: ["spec-coverage"] }), "spec-coverage");
    expect(d).toContain("exigences sans test : REQ-2"); expect(d).toContain("REQ-9");
    const none = project({ ...ONLY_BUILTIN, docs: { spec: "docs/SPEC.md" } }, { "docs/SPEC.md": "rien\n" });
    expect(status(run(none, { names: ["spec-coverage"] }), "spec-coverage")).toBe("ok");
  });
});

describe("modèles", () => {
  const info = { model: "local/petit", providers: { local: { settings: { baseURL: "http://127.0.0.1:8080/v1" } }, cloud: { settings: { baseURL: "https://api.example.com/v1" } }, openai: {} } };
  const known = new Set(["local/petit", "local/gros", "cloud/x", "openai/y"]);
  test("priorité : --model > rôle > default > opencode", () => {
    const cfg = { models: { default: "local/gros", oracle: "local/petit" } };
    expect(M.resolveModels(cfg, undefined)).toMatchObject({ build: "local/gros", oracle: "local/petit" });
    expect(M.resolveModels(cfg, "local/petit").build).toBe("local/petit");
    expect(M.resolveModels({ models: {} }, undefined).build).toBe(null);
    expect(M.describeModel(null, info, known).effective).toBe("local/petit");
  });
  test("localOnly refuse distant et fournisseur sans URL ; modèle inconnu refusé", () => {
    expect(M.isLocalUrl("http://localhost:1234/v1")).toBe(true); expect(M.isLocalUrl("http://[::1]:8/v1")).toBe(true);
    expect(M.isLocalUrl("https://127.example.com")).toBe(false);
    const p = M.modelProblems({ models: { localOnly: true } }, { build: "cloud/x", oracle: "openai/y", recette: "local/inconnu" }, info, known);
    expect(p.join("\n")).toContain("cloud/x » n'est pas un modèle local"); expect(p.join("\n")).toContain("openai/y");
    expect(p.join("\n")).toContain("modèle inconnu d'opencode « local/inconnu »");
    expect(M.modelProblems({ models: { localOnly: false } }, { build: "cloud/x" }, info, known)).toEqual([]);
    expect(M.roleOf({ agents: { build: "harness-build" } }, "harness-build")).toBe("build");
  });
});

describe("contrôle à l'édition (harness-guard)", () => {
  async function load(root: string) {
    const hooks: Record<string, Function> = {};
    const ctx = {
      location: { directory: root },
      permission: { hook: async (n: string, f: Function) => { hooks["perm." + n] = f; } },
      tool: { hook: async (n: string, f: Function) => { hooks["tool." + n] = f; } },
      shell: { hook: async (n: string, f: Function) => { hooks["shell." + n] = f; } },
      session: { hook: async () => {} },
    };
    await guard.setup(ctx);
    return hooks;
  }
  test("erreur de syntaxe ajoutée au résultat de l'outil, rien si vert ; --record refusé à l'agent", async () => {
    const root = project({ ...ONLY_BUILTIN, gates: { syntax: NODE_SYNTAX } });
    const hooks = await load(root);
    const edit = async (file: string, text: string) => {
      write(root, file, text);
      await hooks["tool.execute.before"]({ tool: "write", input: { filePath: join(root, file), content: text }, agent: "harness-build", sessionID: "s1" });
      const e: any = { tool: "write", status: "completed", sessionID: "s1", result: { content: [{ type: "text", text: "ok" }] } };
      await hooks["tool.execute.after"](e);
      return e.result.content.map((c: any) => c.text).join("");
    };
    expect(await edit("src/ok.js", "export const a = 1;\n")).toBe("ok");
    const bad = await edit("src/ko.js", "export const = ;\n");
    expect(bad).toContain("contrôle à l'édition de src/ko.js : ROUGE"); expect(bad).toContain("FAIL syntax");
    let refused = "";
    try { await hooks["tool.execute.before"]({ tool: "bash", input: { command: "oc-gate test --record" }, agent: "harness-build", sessionID: "s2" }); } catch (e: any) { refused = String(e.message); }
    expect(refused).toContain("référence des compteurs de tests");
    let metrics = "";
    try { await hooks["tool.execute.before"]({ tool: "write", input: { filePath: join(root, ".harness/metrics/baseline.json"), content: "{}" }, agent: "harness-build", sessionID: "s3" }); } catch (e: any) { metrics = String(e.message); }
    expect(metrics).toContain("protégé");
    expect(existsSync(join(root, ".harness", "out", "metrics.json"))).toBe(false); // le niveau edit n'écrase pas les mesures
  });
});

describe("pilote", () => {
  test("une ligne « verif: verify.quick » du plan devient la commande de vérification rapide", () => {
    const root = project({ preset: "generic" }, { "PLAN.md": "# Plan\n\n- [ ] T01 Écrire le test\n  fichiers: test/a.test.js\n  verif: `verify.quick`\n- [ ] T02 Coder\n  fichiers: src/a.js\n  verif: quick\n" });
    const r = spawnSync("node", [join(import.meta.dir, "..", "opencode", "harness", "bin", "oc-harness"), "card", "T01"], { cwd: root, encoding: "utf8", env: { ...process.env } });
    expect(r.stdout).toContain("Définition de fini : `oc-verify quick` sortent en VERT");
    const r2 = spawnSync("node", [join(import.meta.dir, "..", "opencode", "harness", "bin", "oc-harness"), "card", "T02"], { cwd: root, encoding: "utf8", env: { ...process.env } });
    expect(r2.stdout).toContain("Définition de fini : `oc-verify quick` sortent en VERT");
  });
});

describe("preset node", () => {
  test("rapport JUnit produit sans script test et avec « node --test » ; autre script jugé au code de sortie", () => {
    const gate = JSON.parse(readFileSync(join(import.meta.dir, "..", "opencode", "harness", "presets", "node.json"), "utf8")).gates.test;
    for (const [scripts, junit] of [[{}, true], [{ test: "node --test" }, true], [{ test: "echo autre" }, false]] as const) {
      const root = project({ ...ONLY_BUILTIN, gates: { test: gate } }, {
        "package.json": JSON.stringify({ type: "module", scripts }),
        "test/a.test.js": `import test from "node:test"; import assert from "node:assert";\ntest("a", () => assert.equal(1, 1));\n` });
      const r = run(root, { names: ["test"] });
      expect(status(r, "test")).toBe("ok");
      expect(r.metrics.junit?.tests ?? null).toBe(junit ? 1 : null);
    }
  });
});

const GOOD_SPEC = `# Besoin
## Demande
Calculer un prix TTC.
## Contraintes techniques
Node 24, aucune dépendance.
## Exigences
- REQ-1 prixTTC(ht, taux) rend ht × (1 + taux / 100), arrondi au centime.
- REQ-2 Une entrée non numérique affiche « Erreur: entrée invalide » et sort avec le code 1.
## Exemples de référence
| Exigence | Entrée | Résultat attendu |
|---|---|---|
| REQ-1 | prixTTC(100, 20) | 120 |
| REQ-2 | cli abc | Erreur: entrée invalide (code 1) |
## Qualité attendue
Tests verts.
`;

describe("spec-format", () => {
  test("besoin conforme : vert ; gabarit, vague, doublon, exemple manquant ou orphelin : rouge", () => {
    const ok = project({ ...ONLY_BUILTIN, docs: { spec: "docs/SPEC.md" } }, { "docs/SPEC.md": GOOD_SPEC });
    const r = run(ok, { names: ["spec-format"] });
    expect(status(r, "spec-format")).toBe("ok"); expect(r.results[0].summary).toBe("2 exigence(s), 2 avec exemple");
    const bad = GOOD_SPEC.replace("Node 24, aucune dépendance.", "<langage, versions>")
      .replace("- REQ-2 Une entrée", "- REQ-1 Une interface intuitive et rapide, une entrée")
      .replace("| REQ-2 | cli abc |", "| REQ-9 | cli abc |").replace("## Demande", "## Besoin global");
    const d = detail(run(project({ ...ONLY_BUILTIN, docs: { spec: "docs/SPEC.md" } }, { "docs/SPEC.md": bad }), { names: ["spec-format"] }), "spec-format");
    for (const m of ["section manquante : « ## Demande »", "gabarit non rempli", "identifiant en double REQ-1", "formulation vague « rapide »", "exemple pour REQ-9, absente des exigences"]) expect(d).toContain(m);
    const tpl = readFileSync(join(import.meta.dir, "..", "opencode", "harness", "templates", "SPEC.md"), "utf8");
    expect(status(run(project({ ...ONLY_BUILTIN, docs: { spec: "docs/SPEC.md" } }, { "docs/SPEC.md": tpl }), { names: ["spec-format"] }), "spec-format")).toBe("fail");
  });
});

describe("oc-harness spec (faux opencode)", () => {
  test("mode sans humain : format refusé -> correction demandée au même agent, même session, puis accepté", async () => {
    // Serveur de modèle factice dans un autre processus (spawnSync bloque celui du test).
    const server = Bun.spawn(["node", "-e", `const s = require("http").createServer((q, r) => r.end("{}")).listen(0, "127.0.0.1", () => console.log(s.address().port))`], { stdout: "pipe" });
    const reader = server.stdout.getReader();
    const port = Number(new TextDecoder().decode((await reader.read()).value).trim());
    try {
      const root = project({ preset: "generic", docs: { spec: "docs/SPEC.md" }, models: { spec: "local/m" } }, { "docs/SPEC.md": "# Besoin\n" });
      const bin = mkdtempSync(join(tmpdir(), "hk-fakeoc-"));
      const good = JSON.stringify(GOOD_SPEC), bad = JSON.stringify(GOOD_SPEC.replace(/\| REQ-2 .*\n/, ""));
      writeFileSync(join(bin, "opencode"), `#!/usr/bin/env node
const fs = require("fs"), a = process.argv.slice(2), log = ${JSON.stringify(join(bin, "calls.log"))};
if (a[0] === "debug") { console.log(JSON.stringify({ model: { providerID: "local", model: "m" }, providers: { local: { settings: { baseURL: "http://127.0.0.1:${port}/v1" } } } })); process.exit(0); }
if (a[0] === "models") { console.log("local/m"); process.exit(0); }
fs.appendFileSync(log, JSON.stringify(a) + "\\n");
const n = fs.readFileSync(log, "utf8").trim().split("\\n").length;
fs.writeFileSync("docs/SPEC.md", n === 1 ? ${bad} : ${good});
console.log(JSON.stringify({ type: "text", part: { text: "Document écrit.\\nSPEC PRÊTE", messageID: "m" + n } }));
`, { mode: 0o755 });
      const r = spawnSync("node", [join(import.meta.dir, "..", "opencode", "harness", "bin", "oc-harness"), "spec", "--auto"], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
      const calls = readFileSync(join(bin, "calls.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
      expect(calls.length).toBe(2);
      for (const c of calls) { expect(c[c.indexOf("--agent") + 1]).toBe("harness-spec"); expect(c[c.indexOf("--model") + 1]).toBe("local/m"); }
      expect(calls[0][calls[0].indexOf("--session") + 1]).toBe(calls[1][calls[1].indexOf("--session") + 1]);
      expect(calls[0][calls[0].indexOf("--session") + 1]).toStartWith("ses");
      expect(calls[1].at(-1)).toContain("exigences sans exemple de référence : REQ-2");
      expect(r.stdout).toContain("format refusé par spec-format : correction demandée au modèle (1/3)");
      expect(r.stdout).toContain("docs/SPEC.md est au format (2 exigence(s), 2 avec exemple)");
      expect(readFileSync(join(root, ".harness", "task.md"), "utf8")).toContain("Mode sans humain");
    } finally { server.kill(); }
  }, 30000);
  test("oc-help liste toutes les commandes du kit ; oc-help <nom> affiche le mode d'emploi", () => {
    const BIN = join(import.meta.dir, "..", "opencode", "harness", "bin");
    const list = spawnSync("node", [join(BIN, "oc-help")], { encoding: "utf8" }).stdout;
    for (const t of ["oc-harness", "oc-doctor", "oc-verify", "oc-gate", "oc-memo", "oc-calc", "oc-probe", "oc-live", "oc-help"]) expect(list).toContain(t);
    expect(spawnSync("node", [join(BIN, "oc-help"), "gate"], { encoding: "utf8" }).stdout).toContain("oc-gate --record");
    expect(spawnSync("node", [join(BIN, "oc-harness"), "help"], { encoding: "utf8" }).stdout).toContain("oc-harness spec");
  });
});
