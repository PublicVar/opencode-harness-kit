#!/usr/bin/env node
// Installeur du harness-kit pour opencode (toutes les instances de la machine).
//   node install.mjs             installe / met à jour (idempotent, sauvegarde préalable)
//   node install.mjs --uninstall retire le kit (blocs marqués, plugins, outils) ; la mémoire machine est gardée
//   node install.mjs --dry-run   affiche ce qui serait fait
// Prérequis : Linux ou macOS, Node >= 22, opencode >= 2 (config « agents » / « permissions »).
// Variables : OPENCODE_CONFIG_HOME (défaut ~/.config/opencode), HARNESS_BIN_DIR (défaut ~/.local/bin)
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "opencode");
const OC = process.env.OPENCODE_CONFIG_HOME ?? join(homedir(), ".config", "opencode");
const BIN = process.env.HARNESS_BIN_DIR ?? join(homedir(), ".local", "bin");
const DRY = process.argv.includes("--dry-run");
const UNINSTALL = process.argv.includes("--uninstall");
const PLUGINS = ["harness-guard.ts", "harness-context.ts", "harness-memory.ts"];
const TOOLS = ["oc-harness", "oc-memo", "oc-verify", "oc-gate", "oc-doctor", "oc-help", "oc-fetch", "oc-calc", "oc-probe", "oc-live"];
const SUPERSEDED = ["context-sentinel.ts"]; // remplacé par harness-context (jauge + masquage)
const MARK = (k) => [`    // >>> harness-kit (${k}) — géré par install.mjs du harness-kit, ne pas éditer entre les marqueurs`, `    // <<< harness-kit (${k})`];
const CREATED = "// harness-kit : clé créée par l'installeur"; // retirée avec le kit
const say = (s) => console.log(`[install] ${DRY ? "(simulation) " : ""}${s}`);
const act = (desc, fn) => { say(desc); if (!DRY) fn(); };

// Prérequis.
const die = (m) => { console.error(`[install] ${m}`); process.exit(2); };
if (process.platform === "win32") die("Windows n'est pas pris en charge (liens symboliques, bash) : utilise WSL.");
if (Number(process.versions.node.split(".")[0]) < 22) die(`Node >= 22 requis (trouvé ${process.versions.node}).`);
const ocv = spawnSync("opencode", ["--version"], { encoding: "utf8" });
const ocMajor = Number((ocv.stdout ?? "").match(/(\d+)\.\d+/)?.[1]);
if (ocv.error) say("attention : opencode introuvable dans le PATH ; installation quand même.");
else if (ocMajor < 2) die(`opencode >= 2 requis (trouvé ${ocv.stdout.trim()}) : le kit écrit la config v2 (« agents », « permissions »).`);
for (const t of ["git", "curl"]) if (spawnSync("sh", ["-c", `command -v ${t}`]).status !== 0) die(`${t} introuvable dans le PATH.`);

let cfgFile = ["opencode.jsonc", "opencode.json"].map((f) => join(OC, f)).find(existsSync);
if (!cfgFile) {
  if (UNINSTALL) die(`config opencode introuvable dans ${OC}`);
  cfgFile = join(OC, "opencode.jsonc");
  act(`aucune config opencode : création de ${cfgFile}`, () => { mkdirSync(OC, { recursive: true }); writeFileSync(cfgFile, '{\n  "$schema": "https://opencode.ai/config.json"\n}\n'); });
}

// Retire les blocs marqués (désinstallation ou réinstallation propre).
function stripBlocks(text) {
  for (const k of ["agents", "permissions"]) {
    // Repère l'ouverture par son préfixe : le commentaire qui suit a pu changer d'une version à l'autre.
    const [, e] = MARK(k);
    const m = text.match(new RegExp(`^ *// >>> harness-kit \\(${k}\\).*$`, "m"));
    const b = m?.[0] ?? "", i = m ? m.index : -1, j = text.indexOf(e);
    if (i < 0 || j <= i) continue;
    if (k === "permissions") text = text.slice(0, i).replace(/,?\s*$/, "\n") + text.slice(j + e.length).replace(/^\n\s*/, "  ");
    else text = text.slice(0, i).replace(/\n$/, "") + text.slice(j + e.length);
  }
  // Clés que l'installeur a créées lui-même : retirées aussi, pour restaurer la config à l'identique.
  for (const k of ["agents", "permissions"])
    text = text.replace(new RegExp(`,\\n  "${k}": [\\[{] ${CREATED}\\n\\s*[\\]}]`), "");
  return text;
}
// Trouve le crochet/accolade fermant correspondant, en sautant chaînes et commentaires.
function matching(text, open) {
  const pairs = { "[": "]", "{": "}" };
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '"') { i++; while (i < text.length && text[i] !== '"') { if (text[i] === "\\") i++; i++; } continue; }
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") { i = text.indexOf("*/", i + 2) + 1; continue; }
    if (c === "[" || c === "{") depth++;
    if (c === "]" || c === "}") { depth--; if (depth === 0) return i; }
  }
  return -1;
}
function insertBlocks(text) {
  const frag = readFileSync(join(SRC, "harness", "opencode.fragment.jsonc"), "utf8");
  const agents = frag.split("//@@AGENTS\n")[1].split("//@@PERMISSIONS")[0].replace(/\s+$/, "");
  const perms = frag.split("//@@PERMISSIONS\n")[1].replace(/\s+$/, "");
  // Agents : juste après l'ouverture de "agents" (l'ordre des clés est sans importance).
  const am = text.match(/^\s*"agents"\s*:\s*\{/m);
  if (am) {
    const at = am.index + am[0].length;
    const [b, e] = MARK("agents");
    text = text.slice(0, at) + `\n${b}\n${agents}\n${e}` + text.slice(at);
  } else {
    const last = text.lastIndexOf("}");
    const [b, e] = MARK("agents");
    text = text.slice(0, last).replace(/\s*$/, "") + `,\n  "agents": { ${CREATED}\n${b}\n${agents.replace(/,\s*$/, "")}\n${e}\n  }\n}\n`;
  }
  // Permissions : à la FIN du tableau de premier niveau (la dernière règle qui correspond gagne).
  const pm = text.match(/^ {0,2}"permissions"\s*:\s*\[/m);
  const [b, e] = MARK("permissions");
  if (pm) {
    const open = pm.index + pm[0].length - 1;
    const close = matching(text, open);
    const before = text.slice(0, close).replace(/\s*$/, "");
    const sep = /[\[,]$/.test(before.replace(/\/\/[^\n]*$/gm, "").trimEnd()) ? "" : ",";
    text = before + sep + `\n${b}\n${perms}\n${e}\n  ` + text.slice(close);
  } else {
    const last = text.lastIndexOf("}");
    text = text.slice(0, last).replace(/\s*$/, "") + `,\n  "permissions": [ ${CREATED}\n${b}\n${perms}\n${e}\n  ]\n}\n`;
  }
  return text;
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const backup = join(OC, `backup-harness-${stamp}`);
act(`sauvegarde de la config dans ${backup}`, () => {
  mkdirSync(join(backup, "plugins"), { recursive: true });
  copyFileSync(cfgFile, join(backup, cfgFile.split("/").pop()));
  for (const f of [...PLUGINS, ...SUPERSEDED]) if (existsSync(join(OC, "plugins", f))) copyFileSync(join(OC, "plugins", f), join(backup, "plugins", f));
});

let text = stripBlocks(readFileSync(cfgFile, "utf8"));
for (const t of TOOLS) { const l = join(BIN, t); try { if (lstatSync(l).isSymbolicLink()) act(`retrait du lien ${l}`, () => unlinkSync(l)); } catch {} }

if (UNINSTALL) {
  for (const p of PLUGINS) if (existsSync(join(OC, "plugins", p))) act(`retrait du plugin ${p}`, () => rmSync(join(OC, "plugins", p)));
  for (const p of SUPERSEDED) if (existsSync(join(OC, "plugins-disabled", p))) act(`réactivation de ${p}`, () => renameSync(join(OC, "plugins-disabled", p), join(OC, "plugins", p)));
  for (const d of ["bin", "lib", "presets", "templates", "opencode.fragment.jsonc"]) if (existsSync(join(OC, "harness", d))) act(`retrait de harness/${d}`, () => rmSync(join(OC, "harness", d), { recursive: true }));
  act(`retrait des blocs harness-kit de ${cfgFile}`, () => writeFileSync(cfgFile, text));
  say("désinstallé (mémoire machine conservée dans harness/memory).");
  process.exit(0);
}

act(`plugins -> ${join(OC, "plugins")}`, () => { mkdirSync(join(OC, "plugins"), { recursive: true }); for (const p of PLUGINS) copyFileSync(join(SRC, "plugins", p), join(OC, "plugins", p)); });
for (const p of SUPERSEDED) if (existsSync(join(OC, "plugins", p)))
  act(`${p} remplacé par harness-context : déplacé dans plugins-disabled/`, () => { mkdirSync(join(OC, "plugins-disabled"), { recursive: true }); renameSync(join(OC, "plugins", p), join(OC, "plugins-disabled", p)); });
act(`outils, bibliothèque, presets, gabarits -> ${join(OC, "harness")}`, () => {
  for (const d of ["bin", "lib", "presets", "templates"]) cpSync(join(SRC, "harness", d), join(OC, "harness", d), { recursive: true, force: true });
  copyFileSync(join(SRC, "harness", "opencode.fragment.jsonc"), join(OC, "harness", "opencode.fragment.jsonc"));
  for (const t of TOOLS) chmodSync(join(OC, "harness", "bin", t), 0o755);
  mkdirSync(join(OC, "harness", "memory"), { recursive: true });
  mkdirSync(join(OC, "harness", "logs"), { recursive: true });
});
act(`liens des outils dans ${BIN}`, () => { mkdirSync(BIN, { recursive: true }); for (const t of TOOLS) { const l = join(BIN, t); if (existsSync(l)) rmSync(l); symlinkSync(join(OC, "harness", "bin", t), l); } });
const next = insertBlocks(text);
act(`agents harness-* et permissions des outils insérés dans ${cfgFile}`, () => writeFileSync(cfgFile, next));
if (!(process.env.PATH ?? "").split(":").includes(BIN)) say(`attention : ${BIN} n'est pas dans le PATH ; ajoute-le (ex. export PATH="${BIN}:$PATH" dans ~/.bashrc ou ~/.zshrc).`);
say(`terminé. Vérifie : opencode debug agents | grep harness ; puis dans un projet : oc-harness init`);
