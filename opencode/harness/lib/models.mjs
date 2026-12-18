// harness-kit — choix du modèle par rôle d'agent, et contrôle qu'il tourne bien sur cette machine.
//
// Un modèle s'écrit comme pour opencode : « fournisseur/modèle » (ex. llamacpp/qwen3-coder).
// Priorité : option --model du pilote, puis HARNESS_MODEL, puis models.<rôle>, puis models.default,
// puis le modèle par défaut d'opencode. Avec models.localOnly (défaut), le pilote refuse un modèle dont le
// fournisseur n'a pas d'URL locale (localhost, 127.x, ::1) : aucun envoi de code à un service distant par erreur.

import { spawnSync } from "node:child_process";

export const ROLES = ["research", "spec", "build", "planner", "critic", "oracle", "recette"];

/** Config opencode résolue (modèle par défaut, fournisseurs) ; null si opencode est absent. */
export function opencodeInfo(root = process.cwd()) {
  const r = spawnSync("opencode", ["debug", "config", "--standalone"], { cwd: root, encoding: "utf8", timeout: 30e3, maxBuffer: 32 << 20 });
  if (r.status !== 0 || !r.stdout) return null;
  let docs; try { docs = JSON.parse(r.stdout); } catch { return null; }
  let model = null, update; const providers = {};
  for (const d of [].concat(docs)) {
    const i = d.info ?? d;
    if (i.update !== undefined) update = i.update;
    if (i.model) model = typeof i.model === "string" ? i.model : i.model.providerID && `${i.model.providerID}/${i.model.modelID ?? i.model.model}`;
    Object.assign(providers, i.provider ?? {}, i.providers ?? {});
  }
  return { model, providers, update };
}

/** Clé d'API déclarée pour un fournisseur (pour interroger un serveur local qui en exige une). */
export function providerKey(info, provider) {
  const p = info?.providers?.[provider];
  return p?.settings?.apiKey ?? p?.options?.apiKey ?? null;
}

/** Modèles connus d'opencode (« opencode models ») ; null si la liste est indisponible. */
export function knownModels(root = process.cwd()) {
  const r = spawnSync("opencode", ["models", "--standalone"], { cwd: root, encoding: "utf8", timeout: 60e3, maxBuffer: 32 << 20 });
  if (r.status !== 0) return null;
  return new Set(r.stdout.split("\n").map((l) => l.trim()).filter((l) => /^[\w.-]+\/\S+$/.test(l)));
}

export const splitModel = (spec) => {
  const [provider, ...rest] = String(spec).split("/");
  return { provider, model: rest.join("/").split("#")[0] };
};

export function isLocalUrl(url) {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return h === "localhost" || h.endsWith(".localhost") || /^127\.\d+\.\d+\.\d+$/.test(h) || h === "::1" || h === "0.0.0.0";
  } catch { return false; }
}

/** Modèle retenu pour chaque rôle (null = défaut d'opencode). */
export function resolveModels(cfg, override = process.env.HARNESS_MODEL) {
  const M = cfg.models ?? {};
  return Object.fromEntries(ROLES.map((r) => [r, override || M[r] || M.default || null]));
}

/** Rôle d'un nom d'agent (cfg.agents : { build: "harness-build", … }). */
export const roleOf = (cfg, agent) => Object.keys(cfg.agents ?? {}).find((k) => cfg.agents[k] === agent) ?? null;

/** Description d'un modèle : fournisseur, URL, local ou non, connu ou non. */
export function describeModel(spec, info, known) {
  const eff = spec ?? info?.model ?? null;
  if (!eff) return { spec: null, effective: null, local: false, known: null, problem: "aucun modèle : ni models.* ni « model » dans la config opencode" };
  const { provider, model } = splitModel(eff);
  const p = info?.providers?.[provider];
  const baseURL = p?.settings?.baseURL ?? p?.options?.baseURL ?? null;
  const local = !!baseURL && isLocalUrl(baseURL);
  const isKnown = known ? known.has(eff.split("#")[0]) : null;
  return { spec, effective: eff, provider, model, baseURL, local, known: isKnown };
}

/** Problèmes bloquants pour lancer les agents avec ces modèles. */
export function modelProblems(cfg, models, info, known) {
  const problems = [];
  const seen = new Set();
  for (const [role, spec] of Object.entries(models)) {
    const d = describeModel(spec, info, known);
    const key = d.effective ?? "∅";
    if (seen.has(key)) continue;
    seen.add(key);
    if (d.problem) { problems.push(`${role} : ${d.problem}`); continue; }
    if (d.known === false) problems.push(`${role} : modèle inconnu d'opencode « ${d.effective} » (voir « opencode models »)`);
    if (cfg.models?.localOnly !== false && !d.local) problems.push(`${role} : « ${d.effective} » n'est pas un modèle local (fournisseur ${d.provider}, URL ${d.baseURL ?? "aucune"}). Choisis un modèle local, ou mets models.localOnly à false.`);
  }
  return problems;
}
