// harness-guard (harness-kit) : garde-fous déterministes pour toute session opencode.
//
// Toujours actif (n'importe quel projet) :
//   - chemins : rien hors du projet, secrets illisibles, plan de contrôle protégé (.opencode/, .git/…)
//   - shell : analyse segment par segment (sudo, disque, réseau sortant, exfiltration, sous-shells,
//     programmes interactifs, git destructif), environnement assaini (aucun jeton hérité)
//   - contenu : pas de secret en dur, pas de marqueur de masquage du harness recopié
//   - boucles : 3 appels identiques = refus ; sorties d'outils caviardées
// Projet « harness » (.harness/harness.json) en plus :
//   - règles de la stack (paquets autorisés, commandes interdites, chemins protégés) depuis la config
//   - verrou des tests committés (déverrouillage : registre du pilote seulement)
//   - anti-paralysie des agents harness-* (lectures sans écriture)
//   - contrôle à l'édition : les gates de niveau « edit » (syntaxe…) tournent sur le fichier écrit ;
//     en cas d'échec, l'erreur est ajoutée au résultat de l'outil (correction immédiate, pas en fin de tâche)
// Tout refus est motivé (le message revient au modèle) et journalisé dans .harness/logs/audit.jsonl
// (ou ~/.config/opencode/harness/logs/ hors projet harness).

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
// @ts-ignore — module ESM partagé avec les outils Node
import { KIT_HOME, loadConfig, rx } from "../harness/lib/config.mjs";
// @ts-ignore — module ESM partagé avec les outils Node
import { formatResults, resolveGates, runGates } from "../harness/lib/gates.mjs";

type Verdict = { ok: true } | { ok: false; why: string };
const OK: Verdict = { ok: true };
const no = (why: string): Verdict => ({ ok: false, why: `GARDE-FOU : ${why}` });

const SECRET_READ = [
  /(^|\/)\.env\.local$/, /(^|\/)\.env\.[^/]*\.local$/, /\.(pem|key|p12|pfx|kdbx)$/i, /(^|\/)\.ssh\//,
  /(^|\/)\.git\/(config|credentials)/, /(^|\/)secrets?(\/|\.|$)/i, /(^|\/)auth\.json$/, /(^|\/)\.npmrc$/, /(^|\/)\.pypirc$/,
];
const BASE_PROTECT: Array<[RegExp, string]> = [
  [/^\.opencode\//, "configuration et plugins opencode du projet (plan de contrôle)"],
  [/(^|\/)\.git\//, "dépôt git"],
  [/^\.harness\/(task\.md|logs\/|runs\/|unlocked\.json|harness\.json|planner-format\.md|a-relire\.md)/, "fichiers du pilote harness"],
  [/^\.harness\/memory\//, "la mémoire s'écrit uniquement via oc-memo add (validation, dédoublonnage)"],
  [/^\.harness\/(metrics|out)\//, "mesures des gates (référence des compteurs de tests) : tenues par oc-gate et le pilote"],
  [/^\.harness\/cache\//, "pages lues par oc-fetch : preuve des citations, tenue par oc-fetch seul"],
  [/(^|\/)(vendor|node_modules|\.venv|venv|__pycache__)\//, "dossier de dépendances généré"],
  [/(^|\/)(composer\.lock|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|uv\.lock|Cargo\.lock|symfony\.lock)$/, "fichier de verrouillage : passe par le gestionnaire de paquets"],
];
const HARNESS_PROTECT: Array<[RegExp, string]> = [
  [/^AGENTS\.md$/, "règles du projet (seul l'humain les modifie)"],
  [/^PLAN\.md$/, "PLAN.md est tenu par le pilote oc-harness"],
];
const BASE_SHELL_DENY: Array<[RegExp, string]> = [
  [/^(sudo|su|doas|pkexec)\b/, "élévation de privilèges interdite"],
  [/^(mkfs|dd|shred|wipefs|fdisk|parted)\b/, "commande disque destructive"],
  [/^(shutdown|reboot|poweroff|halt|systemctl|service)\b/, "contrôle système interdit"],
  [/^(kill|pkill|killall)\b/, "arrêt de processus interdit (demande à l'humain)"],
  [/^(ssh|scp|sftp|rsync|nc|ncat|netcat|socat|telnet|ftp)\b/, "accès réseau sortant interdit"],
  [/^(env|printenv|export|set)\s*$/, "affichage de l'environnement interdit"],
  [/^(npm|pnpm|yarn|bun)\s+(i|install|add)\b.*\s(-g|--global)\b|^pip3?\s+install\b.*--user|^(sudo\s+)?(apt|apt-get|snap|brew)\b/, "installation globale/système interdite"],
  [/^docker\b.*\b(prune|rmi|kill|--privileged|-v\s+\/:|--volume\s+\/:)\b/, "opération docker dangereuse"],
  [/^git\s+(push|reset|clean|rebase|filter-branch|reflog|gc|remote|config)\b/, "opération git réservée à l'humain / au pilote"],
  [/^chmod\b.*\b(777|-R|--recursive)\b|^chown\b/, "changement de droits interdit"],
  [/^(curl|wget)\b.*(\s-d\s*@|--data(-binary|-raw)?\s*@|\s-T\s|--upload-file|\s-F\s)/, "envoi de fichiers interdit"],
  [/^(eval|exec|source|\.)\s/, "exécution indirecte interdite"],
  [/^(bash|sh|zsh|dash)\s+-c\b|^(bash|sh|zsh)\s*$/, "sous-shell interdit : lance la commande directement"],
  [/^(cat|less|more|head|tail|grep|rg|sed|awk)\b.*(\.env\.local|\.pem\b|id_rsa|\.ssh\/|\.config\/opencode\/opencode\.json)/, "lecture de secret interdite"],
  [/^(vim|vi|nano|emacs|less|more|top|htop|watch)\b/, "programme interactif : il bloquerait la session"],
];
const HARNESS_SHELL_DENY: Array<[RegExp, string]> = [
  [/^oc-gate\b.*--record\b/, "la référence des compteurs de tests est figée par le pilote (ou l'humain), jamais par un agent"],
  [/^git\s+(checkout|restore|switch|stash|branch|tag|merge|cherry-pick|revert|am|apply|commit)\b/, "historique git réservé au pilote oc-harness (il committe après vérification et sait annuler un essai)"],
];
const ENV_KEEP = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TERM", "TZ", "PWD", "TMPDIR",
  "XDG_RUNTIME_DIR", "DOCKER_HOST", "UID", "GID", "SHLVL", "VIRTUAL_ENV", "NVM_DIR", "NODE_PATH", "GOPATH", "CARGO_HOME", "JAVA_HOME"]);
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g, /\bATATT[A-Za-z0-9_=-]{20,}/g, /\bgh[pousr]_[A-Za-z0-9]{20,}/g, /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g, /\bxox[abpr]-[A-Za-z0-9-]{10,}/g, /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(APP_SECRET|PASSWORD|PASSWD|API_KEY|TOKEN|SECRET)\s*[=:]\s*["']?[^\s"']{8,}/gi,
];
const MASK_MARKER = /HARNESS-MASQUÉ|\[observation ancienne masquée/;
const PARALYSIS: Record<string, { warn: number; block: number }> = {
  "harness-build": { warn: 25, block: 40 }, "harness-recette": { warn: 15, block: 25 }, "harness-oracle": { warn: 12, block: 20 },
  "harness-research": { warn: 25, block: 40 }, "harness-planner": { warn: 15, block: 25 }, "harness-critic": { warn: 12, block: 20 }, "harness-spec": { warn: 15, block: 25 },
};
const READ_TOOLS = new Set(["read", "grep", "glob"]);
const WRITE_TOOLS = new Set(["write", "edit", "patch", "apply_patch", "multiedit"]);

export default {
  id: "harness-guard",
  async setup(ctx: any) {
    const ROOT: string = ctx?.location?.directory ?? process.cwd();
    const cfg = loadConfig(ROOT);
    const realRoot = safeReal(ROOT);
    const LOG_DIR = cfg.enabled ? join(ROOT, ".harness", "logs") : join(KIT_HOME, "logs");
    try { mkdirSync(LOG_DIR, { recursive: true }); } catch {}
    const PAGES = new RegExp(`^${String(cfg.research?.dir ?? "docs/sources").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\/+$/, "")}\/pages\/`);
    const PROTECT: Array<[RegExp, string]> = [...BASE_PROTECT, [PAGES, "pages citées figées par le pilote (preuve des citations)"], ...(cfg.enabled ? HARNESS_PROTECT : []),
      ...cfg.protect.map((p: any) => [rx(p.path), p.why] as [RegExp, string])];
    const SECRETS = [...SECRET_READ, ...cfg.secretRead.map((s: string) => rx(s))];
    const SHELL_DENY: Array<[RegExp, string]> = [...BASE_SHELL_DENY, ...(cfg.enabled ? HARNESS_SHELL_DENY : []),
      ...cfg.shellDeny.map((d: any) => [rx(d.re), d.why] as [RegExp, string])];
    const hosts = (cfg.network?.allowHosts ?? []).map((h: string) => h.replace(/\./g, "\\.")).join("|") || "localhost";
    const NET_ALLOWED = new RegExp(`^(curl|wget)\\b.*\\bhttps?:\\/\\/(${hosts})(:\\d+)?(\\/|\\s|$|["'])`);
    const testPrefixes: string[] = cfg.paths.tests ?? [];
    const EDIT_GATES = cfg.enabled ? resolveGates(cfg).filter((g: any) => g.level === "edit" && !g.off) : [];
    const pendingWrites = new Map<string, string[]>();

    const audit = (entry: Record<string, unknown>) => {
      try { appendFileSync(join(LOG_DIR, "audit.jsonl"), JSON.stringify({ ts: new Date().toISOString(), root: cfg.enabled ? undefined : ROOT, ...entry }) + "\n"); } catch {}
    };
    function safeReal(p: string): string {
      try { return realpathSync(p); } catch {
        const parent = dirname(p);
        if (parent === p) return p;
        return join(safeReal(parent), p.slice(parent.length + 1));
      }
    }
    function rel(p: string): string | null {
      if (typeof p !== "string" || !p) return null;
      const abs = safeReal(isAbsolute(p) ? p : resolve(ROOT, p.replace(/^~(?=\/)/, process.env.HOME ?? "~")));
      const r = relative(realRoot, abs);
      if (r.startsWith("..") || isAbsolute(r)) return null;
      return r.split("\\").join("/");
    }
    const trackedInHead = (r: string) => spawnSync("git", ["cat-file", "-e", `HEAD:${r}`], { cwd: ROOT }).status === 0;
    function unlockedByOracle(r: string): boolean {
      try {
        const card = readFileSync(join(ROOT, ".harness", "task.md"), "utf8");
        const line = card.split("\n").find((l) => l.startsWith("Tests déverrouillés par l'oracle :"));
        return !!line && line.includes(r);
      } catch { return false; }
    }
    function checkPath(p: string, mode: "read" | "write"): Verdict {
      const r = rel(p);
      if (r === null) return no(`chemin hors du projet (${p}). Tu travailles uniquement dans ${ROOT}.`);
      if (SECRETS.some((re) => re.test(r))) return no(`${r} peut contenir des secrets : accès refusé.`);
      if (mode === "write") {
        for (const [re, why] of PROTECT) if (re.test(r)) return no(`${r} est protégé : ${why}.`);
        if (cfg.enabled && testPrefixes.some((t) => r.startsWith(t)) && rx(cfg.paths.testFile).test(r) && trackedInHead(r) && !unlockedByOracle(r)) {
          return no(`${r} est un test déjà validé et committé : il est verrouillé. S'il échoue, corrige le code. S'il contredit la documentation, dis-le dans ton rapport : l'oracle du harness arbitrera.`);
        }
      }
      return OK;
    }
    function segments(cmd: string): string[] {
      const out: string[] = [];
      const subs = [...cmd.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)].map((m) => m[1] ?? m[2]);
      for (const s of [cmd, ...subs]) {
        for (const part of s.replace(/\$\([^()]*\)|`[^`]*`/g, " SUB ").replace(/"[^"]*"|'[^']*'/g, (q) => q.replace(/[|;&]/g, " ")).split(/\|\||&&|;|\||\n|(?<!>)&(?!>)/)) { // « 2>&1 » n'est pas un séparateur
          let seg = part.trim();
          for (let i = 0; i < 4; i++) {
            seg = seg.replace(/^rtk\s+(proxy\s+)?/, "").replace(/^(timeout\s+\S+|nice(\s+-n\s*\d+)?|time|command)\s+/, "").replace(/^([A-Z_][A-Z0-9_]*=\S*\s+)+/, "");
          }
          if (seg) out.push(seg);
        }
      }
      return out;
    }
    function checkPackages(seg: string): Verdict {
      const lists: Record<string, string[]> = cfg.packages ?? {};
      const m = seg.match(/^(?:\S*\/)?(composer|npm|pnpm|yarn|bun|pip3?|uv|poetry|cargo)\s+(require|req|r|install|i|add)\b(.*)$/);
      if (!m) return OK;
      const mgr = m[1].replace(/^pip3$/, "pip").replace(/^(pnpm|yarn|bun)$/, "npm").replace(/^(uv|poetry)$/, "pip");
      const allow = lists[mgr];
      const pkgs = m[3].replace(/\d*>&?\S*/g, " ").split(/\s+/).filter((x) => x && !x.startsWith("-"))
        .map((x) => x.replace(/^["']|["']$/g, "").replace(/(?<=.)[@:=<>~^].*$/, ""));
      if (!pkgs.length) return OK; // « install » sans nom : installe le manifeste existant
      if (!allow) { audit({ layer: "packages", decision: "audit", manager: mgr, pkgs }); return OK; }
      const bad = pkgs.filter((p) => !allow.some((a: string) => rx(a).test(p)));
      return bad.length ? no(`paquet(s) hors liste blanche ${mgr} : ${bad.join(", ")} (autorisés : ${allow.join(" ")}). Demande à l'humain d'étendre .harness/harness.json.`) : OK;
    }
    // Lecture web : réservée à l'agent documentaliste, qui n'a en retour que des commandes de lecture.
    const RESEARCH_AGENT = cfg.agents?.research ?? "harness-research";
    const NEED_SOURCE = `Les règles externes vérifiées sont dans ${cfg.research?.dir ?? "docs/sources"}/ : lis-les. S'il manque un fait, écris une ligne seule « SOURCE MANQUANTE : <question précise> » et arrête-toi : le pilote fait faire la recherche puis te relance.`;
    const RESEARCH_SHELL = /^(oc-fetch|oc-calc|oc-gate\s+sources|ls|head|tail|cat|grep|rtk\s+grep|wc|sort|uniq|echo|sed\s+-n)(\s|$)/;
    function checkShell(cmd: string, agent?: string): Verdict {
      if (typeof cmd !== "string" || !cmd.trim()) return OK;
      if (agent === RESEARCH_AGENT) {
        for (const seg of segments(cmd)) if (!RESEARCH_SHELL.test(seg)) return no(`« ${seg.slice(0, 60)} » refusé : le documentaliste n'a que oc-fetch, oc-calc, oc-gate sources et des lectures.`);
      } else if (segments(cmd).some((seg) => /^oc-fetch\b/.test(seg)) && String(agent ?? "").startsWith("harness-")) {
        return no(`oc-fetch est réservé à l'agent ${RESEARCH_AGENT}. ${NEED_SOURCE}`);
      }
      if (cmd.length > 2000) return no("commande trop longue : écris un fichier avec l'outil write plutôt qu'un heredoc.");
      if (/<<\s*['"]?\w+/.test(cmd)) return no("heredoc interdit : utilise l'outil write pour créer un fichier.");
      for (const seg of segments(cmd)) {
        for (const [re, why] of SHELL_DENY) if (re.test(seg)) return no(`« ${seg.slice(0, 80)} » refusé : ${why}.`);
        if (/^(curl|wget)\b/.test(seg) && !NET_ALLOWED.test(seg)) return no(`« ${seg.slice(0, 80)} » refusé : réseau sortant interdit (hôtes permis : ${cfg.network.allowHosts.join(", ")}).`);
        if (/^rm\b/.test(seg)) {
          if (/\s-[a-zA-Z]*[rR]|--recursive/.test(seg)) return no("rm récursif interdit : supprime les fichiers un par un.");
          for (const a of seg.split(/\s+/).slice(1).filter((x) => !x.startsWith("-"))) {
            if (/[*?]/.test(a)) return no("rm avec joker interdit : nomme chaque fichier.");
            const v = checkPath(a, "write"); if (!v.ok) return v;
          }
        }
        if (/^(mv|cp|tee|touch|mkdir|ln)\b/.test(seg)) for (const a of seg.split(/\s+/).slice(1).filter((x) => !x.startsWith("-"))) { const v = checkPath(a, "write"); if (!v.ok) return v; }
        for (const m of seg.matchAll(/(?:^|[^0-9&])>>?\s*([^\s;&|]+)/g)) { if (m[1] === "/dev/null") continue; const v = checkPath(m[1], "write"); if (!v.ok) return v; }
        const cd = seg.match(/^cd\s+(\S+)/);
        if (cd && !checkPath(cd[1], "read").ok) return no("cd hors du projet interdit.");
        const p = checkPackages(seg); if (!p.ok) return p;
      }
      return OK;
    }
    function toolPaths(tool: string, input: any): Array<[string, "read" | "write"]> {
      const p = input?.filePath ?? input?.path ?? input?.file;
      const mode: "read" | "write" = WRITE_TOOLS.has(tool) ? "write" : "read";
      const out: Array<[string, "read" | "write"]> = [];
      if (typeof p === "string") out.push([p, mode]);
      if (typeof input?.patchText === "string") for (const m of input.patchText.matchAll(/\*\*\* (?:Add|Update|Delete) File: (.+)/g)) out.push([m[1].trim(), "write"]);
      return out;
    }
    // Notes de travail et pages brutes du documentaliste : non vérifiées, réservées à lui. Les autres lisent les fiches.
    const RESEARCH_PRIVATE = new RegExp(`(^|[\\s/"'=])(${[cfg.research?.work ?? ".harness/research", cfg.research?.cache ?? ".harness/cache/web"].map((d: string) => d.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\/web$/, "")).join("|")})(/|$)`);
    const otherHarnessAgent = (agent?: string) => String(agent ?? "").startsWith("harness-") && agent !== RESEARCH_AGENT;
    const PRIVATE_WHY = `notes de travail non vérifiées du documentaliste : lis seulement les fiches validées de ${cfg.research?.dir ?? "docs/sources"}/.`;
    function evaluate(tool: string, input: any, agent?: string): Verdict {
      if (otherHarnessAgent(agent)) {
        const bits = [input?.command, input?.filePath, input?.path, input?.file, input?.pattern].filter((x) => typeof x === "string");
        if (bits.some((b) => RESEARCH_PRIVATE.test(rel(b) ?? b) || RESEARCH_PRIVATE.test(b))) return no(PRIVATE_WHY);
      }
      if (tool === "shell" || tool === "bash") return checkShell(input?.command, agent);
      if (/^(webfetch|websearch|codesearch)$/.test(tool) && String(agent ?? "").startsWith("harness-"))
        return no(`accès web direct interdit aux agents du harness. ${NEED_SOURCE}`);
      for (const [p, mode] of toolPaths(tool, input)) { const v = checkPath(p, mode); if (!v.ok) return v; }
      const text = [input?.content, input?.newString, input?.patchText].filter((x) => typeof x === "string").join("\n");
      if (MASK_MARKER.test(text)) return no("ce contenu est un marqueur de masquage du harness, pas du code (recopié d'un ancien appel). Relis le fichier avec read, puis écris le contenu COMPLET et réel.");
      if (text && SECRET_PATTERNS.slice(0, 7).some((re) => { re.lastIndex = 0; return re.test(text); })) return no("le contenu contient ce qui ressemble à un secret. Utilise une variable d'environnement.");
      return OK;
    }

    await ctx.permission.hook("evaluate", async (e: any) => {
      try {
        if (e.effect === "deny") return;
        const res: string[] = Array.isArray(e.resources) ? e.resources : [];
        let v: Verdict = OK;
        if (e.action === "shell") v = checkShell(res.join(" "), e.agent);
        else if (e.action === "edit") for (const r of res) { v = checkPath(r, "write"); if (!v.ok) break; }
        else if (e.action === "read") for (const r of res) { v = checkPath(r, "read"); if (!v.ok) break; if (otherHarnessAgent(e.agent) && RESEARCH_PRIVATE.test(rel(r) ?? r)) { v = no(PRIVATE_WHY); break; } }
        if (!v.ok) { e.effect = "deny"; e.message = v.why; audit({ layer: "permission", session: e.sessionID, agent: e.agent, action: e.action, resources: res, decision: "deny", why: v.why }); }
      } catch (err) { audit({ layer: "permission", error: String(err) }); }
    });

    const history = new Map<string, string[]>();
    const readStreak = new Map<string, number>();
    await ctx.tool.hook("execute.before", async (e: any) => {
      const tool = String(e?.tool ?? "").toLowerCase();
      const v = evaluate(tool, e?.input, e?.agent);
      if (!v.ok) { audit({ layer: "before", session: e.sessionID, agent: e.agent, tool, input: brief(e.input), decision: "deny", why: v.why }); throw new Error(v.why); }
      if (EDIT_GATES.length && WRITE_TOOLS.has(tool)) pendingWrites.set(e.sessionID, toolPaths(tool, e?.input).filter(([, m]) => m === "write").map(([p]) => rel(p)).filter((r): r is string => !!r));
      const lim = PARALYSIS[e.agent];
      if (lim) {
        if (WRITE_TOOLS.has(tool)) readStreak.set(e.sessionID, 0);
        else if (READ_TOOLS.has(tool)) {
          const n = (readStreak.get(e.sessionID) ?? 0) + 1;
          readStreak.set(e.sessionID, n);
          if (n > lim.block) {
            audit({ layer: "paralysis", session: e.sessionID, agent: e.agent, tool, decision: "deny" });
            throw new Error(`GARDE-FOU : ${n - 1} lectures d'affilée sans rien écrire. Lecture refusée : écris MAINTENANT ton livrable avec l'outil write (une première version suffit), puis vérifie et corrige.`);
          }
        }
      }
      const sig = tool + ":" + JSON.stringify(e?.input ?? {});
      const h = history.get(e.sessionID) ?? [];
      const repeats = h.slice(-10).filter((s) => s === sig).length;
      h.push(sig); if (h.length > 50) h.shift(); history.set(e.sessionID, h);
      if (repeats >= 2) {
        audit({ layer: "loop", session: e.sessionID, agent: e.agent, tool, input: brief(e.input), decision: "deny" });
        throw new Error(`GARDE-FOU : boucle détectée (appel ${tool} identique déjà fait ${repeats} fois). Le résultat ne changera pas. Change d'approche : relis l'erreur, consulte la mémoire (oc-memo search <mot>), ou termine en expliquant le blocage.`);
      }
      audit({ layer: "before", session: e.sessionID, agent: e.agent, tool, input: brief(e.input), decision: "allow" });
    });

    try {
      await ctx.shell.hook("create.before", async (e: any) => {
        if (!e?.env || typeof e.env !== "object") return;
        const clean: Record<string, string> = {};
        for (const [k, val] of Object.entries(e.env)) if (ENV_KEEP.has(k) || k.startsWith("LC_")) clean[k] = String(val);
        Object.assign(clean, { CI: "1", NO_COLOR: "1", TERM: "dumb", PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0",
          COMPOSER_NO_INTERACTION: "1", PIP_NO_INPUT: "1", npm_config_yes: "true", SYMFONY_DEPRECATIONS_HELPER: "disabled" });
        const removed = Object.keys(e.env).filter((k) => !(k in clean));
        e.env = clean;
        audit({ layer: "shell-env", command: String(e.command ?? "").slice(0, 80), removed: removed.length, secretsRemoved: removed.filter((k) => /TOKEN|SECRET|KEY|PASS|AUTH|CRED/i.test(k)) });
        if (typeof e.timeout !== "number" || e.timeout > 360000) e.timeout = 360000;
      });
    } catch (err) { audit({ layer: "shell", error: "shell.hook indisponible: " + String(err) }); }

    const failStreak = new Map<string, number>();
    await ctx.tool.hook("execute.after", async (e: any) => {
      try {
        const failed = e.status === "error" || (e.result?.metadata?.exit ?? 0) !== 0;
        const n = failed ? (failStreak.get(e.sessionID) ?? 0) + 1 : 0;
        failStreak.set(e.sessionID, n);
        if (e.status !== "completed" || !e.result) return;
        const content = Array.isArray(e.result.content) ? e.result.content : [];
        let redacted = false;
        for (const part of content) {
          if (part?.type !== "text" || typeof part.text !== "string") continue;
          let t = part.text;
          for (const re of SECRET_PATTERNS) { re.lastIndex = 0; t = t.replace(re, (m) => { redacted = true; return m.slice(0, 4) + "…[CAVIARDÉ]"; }); }
          part.text = t;
        }
        const lim = PARALYSIS[e.agent];
        if (lim && (readStreak.get(e.sessionID) ?? 0) === lim.warn) content.push({ type: "text", text: `\n[harness] ${lim.warn} lectures sans écriture. Tu en sais assez : écris maintenant ton livrable (outil write), puis vérifie. Au-delà de ${lim.block}, la lecture sera bloquée.` });
        const written = WRITE_TOOLS.has(String(e.tool ?? "").toLowerCase()) ? pendingWrites.get(e.sessionID) ?? [] : [];
        pendingWrites.delete(e.sessionID);
        const files = written.filter((f) => existsSync(join(ROOT, f)));
        if (EDIT_GATES.length && files.length) {
          const res = runGates(cfg, ROOT, { level: "edit", files });
          const failed = res.results.filter((r: any) => r.status === "fail");
          if (failed.length) {
            content.push({ type: "text", text: `\n[harness] contrôle à l'édition de ${files.join(", ")} : ROUGE. Corrige maintenant, avant toute autre chose :\n${formatResults(failed, { max: 15 })}` });
            audit({ layer: "edit-gate", session: e.sessionID, files, failed: failed.map((r: any) => r.name) });
          }
        }
        if (n >= 3) content.push({ type: "text", text: `\n[harness] ${n} échecs consécutifs. Arrête de réessayer la même chose : lis la PREMIÈRE erreur, ouvre le fichier et la ligne citée, vérifie la documentation, puis corrige une seule cause.` });
        if (redacted) audit({ layer: "after", session: e.sessionID, tool: e.tool, redacted: true });
        e.result = { ...e.result, content };
      } catch (err) { audit({ layer: "after", error: String(err) }); }
    });

    function brief(input: any): unknown {
      if (!input || typeof input !== "object") return input;
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) o[k] = typeof v === "string" && v.length > 160 ? v.slice(0, 160) + `…(${v.length})` : v;
      return o;
    }
    audit({ layer: "setup", msg: `harness-guard actif (${cfg.enabled ? "projet harness, preset " + cfg.preset : "mode base"})` });
  },
};
