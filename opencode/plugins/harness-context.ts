// harness-context (harness-kit) : gestion du contexte pour toute session opencode.
// Masquage/élagage : toujours actifs. Carte de tâche épinglée et retrait des outils inutiles :
// seulement pour les sessions lancées par le pilote oc-harness (variable HARNESS_TASK).
//
// Principe : la fenêtre (128K) n'est pas un budget à remplir. Un modèle quantifié en 2 bits
// se dégrade vite avec la longueur ; on vise une session courte et dense.
//   1. Masquage d'observations : seules les N dernières sorties d'outils restent verbatim ;
//      les plus anciennes deviennent une ligne (outil, cible, code de sortie, dernière ligne).
//   2. Élagage : raisonnements des anciens tours supprimés (le serveur les conserve sinon,
//      preserve_thinking=true), contenus des anciens write/edit remplacés par un résumé.
//   3. Les deux opérations avancent PAR LOTS (frontière multiple de BATCH) : le préfixe du
//      prompt ne change qu'un appel sur BATCH, le cache KV de llama.cpp reste réutilisable.
//   4. Mission épinglée : .harness/task.md (écrit par le pilote) est injecté dans le prompt
//      système, une fois par session (stable, donc pas d'invalidation de cache).
//   5. Jauge : au-delà de WARN de la fenêtre, consigne de conclure.
//   6. Compaction : gabarit de résumé structuré en français (objectif / fait / erreurs / suite).
//   7. Outils inutiles retirés de la requête (moins de tokens, moins de tentations).

import { existsSync, readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
// @ts-ignore — module ESM partagé
import { KIT_HOME, loadConfig } from "../harness/lib/config.mjs";

const DROP_TOOLS = [
  "automation_create", "automation_delete", "automation_list", "automation_pause", "automation_resume",
  "classify", "websearch", "webfetch", "opencode_worktree_remove", "cd",
];

const COMPACTION_TEMPLATE = `Tu résumes une session de développement pour qu'elle reprenne sans perte. Réponds en français, avec EXACTEMENT ces sections, sans rien inventer :
## Objectif
(la tâche en cours, avec son identifiant Txx si connu)
## Fait
(liste : fichier modifié — ce qui a changé ; commandes de vérification passées)
## Décisions et contraintes
(choix techniques retenus, règles de la spec utilisées, chiffres exacts)
## Erreurs non résolues
(message d'erreur EXACT, fichier:ligne, ce qui a déjà été essayé sans succès)
## Prochaine action
(une seule action concrète)
Ne recopie pas de code au-delà de 5 lignes.`;

export default {
  id: "harness-context",
  async setup(ctx: any) {
    const ROOT: string = ctx?.location?.directory ?? process.cwd();
    const cfg = loadConfig(ROOT);
    const CFG = { maskMinChars: 300, charsPerToken: 3.3, taskMaxChars: 6000, ...cfg.context };
    // Session pilotée : le pilote exporte HARNESS_TASK (chemin de la carte de tâche).
    const TASK_FILE: string | undefined = process.env.HARNESS_TASK;
    const LOG = cfg.enabled ? join(ROOT, ".harness", "logs") : join(KIT_HOME, "logs");
    try { mkdirSync(LOG, { recursive: true }); } catch {}
    const pinned = new Map<string, string>();   // session -> bloc épinglé (figé à la 1re requête)
    const warned = new Map<string, number>();

    const metric = (o: Record<string, unknown>) => {
      try { appendFileSync(join(LOG, "context.jsonl"), JSON.stringify({ ts: new Date().toISOString(), ...o }) + "\n"); } catch {}
    };

    function partChars(p: any): number {
      if (!p) return 0;
      if (typeof p.text === "string") return p.text.length;
      if (p.type === "tool-call") return JSON.stringify(p.input ?? {}).length;
      if (p.type === "tool-result") return JSON.stringify(p.result ?? {}).length;
      return 0;
    }
    const estimate = (system: any[], messages: any[]) => {
      let c = 0;
      for (const s of system ?? []) c += typeof s?.text === "string" ? s.text.length : 0;
      for (const m of messages ?? []) for (const p of m?.content ?? []) c += partChars(p);
      return Math.round(c / CFG.charsPerToken);
    };

    function resultText(r: any): string {
      if (!r) return "";
      if (typeof r.value === "string") return r.value;
      try { return JSON.stringify(r.value); } catch { return ""; }
    }

    function stub(name: string, input: any, text: string): string {
      const target = input?.path ?? input?.filePath ?? input?.command ?? input?.pattern ?? "";
      const lines = text.split("\n").filter((l) => l.trim());
      const last = (lines[lines.length - 1] ?? "").slice(0, 160);
      const err = lines.find((l) => /error|erreur|fail|exception|fatal/i.test(l))?.slice(0, 200);
      return `[observation ancienne masquée par le harness] ${name} ${String(target).slice(0, 120)} — ${lines.length} lignes.` +
        (err ? ` Première erreur : ${err}` : ` Fin : ${last}`) + ` (relance l'outil si tu en as encore besoin)`;
    }

    function pinnedBlock(sessionID: string): string {
      if (pinned.has(sessionID)) return pinned.get(sessionID)!;
      let block = "";
      const task = TASK_FILE;
      if (task && existsSync(task)) {
        const t = readFileSync(task, "utf8").slice(0, CFG.taskMaxChars);
        block = `# Mission en cours (épinglée par le harness, toujours valable même après compaction)\n${t}`;
      }
      pinned.set(sessionID, block);
      return block;
    }

    const handler = async (e: any, kind: string) => {
      try {
        if (TASK_FILE && e?.tools && typeof e.tools === "object") for (const t of DROP_TOOLS) delete e.tools[t];
        if (!Array.isArray(e?.messages)) return;
        const before = estimate(e.system, e.messages);

        // Index des appels d'outils (id -> nom, entrée).
        const calls = new Map<string, { name: string; input: any }>();
        for (const m of e.messages) for (const p of m?.content ?? []) if (p?.type === "tool-call") calls.set(p.id, { name: p.name, input: p.input });

        // 1. Masquage par lots des sorties d'outils anciennes.
        const results: any[] = [];
        for (const m of e.messages) for (const p of m?.content ?? []) if (p?.type === "tool-result") results.push(p);
        const maskCount = Math.floor(Math.max(0, results.length - CFG.keepResults) / CFG.batch) * CFG.batch;
        let masked = 0;
        for (let i = 0; i < maskCount; i++) {
          const p = results[i];
          const text = resultText(p.result);
          if (text.length < CFG.maskMinChars || text.startsWith("[observation ancienne")) continue;
          const c = calls.get(p.id);
          p.result = { type: "text", value: stub(p.name ?? c?.name ?? "outil", c?.input, text) };
          masked++;
        }

        // 2. Élagage par lots : raisonnements et gros contenus écrits des anciens messages assistant.
        const assistants = e.messages.filter((m: any) => m?.role === "assistant");
        const pruneCount = Math.floor(Math.max(0, assistants.length - CFG.keepReasoning) / CFG.batch) * CFG.batch;
        let pruned = 0;
        for (let i = 0; i < pruneCount; i++) {
          const m = assistants[i];
          if (!Array.isArray(m.content)) continue;
          const kept = m.content.filter((p: any) => p?.type !== "reasoning");
          pruned += m.content.length - kept.length;
          m.content = kept;
          for (const p of kept) {
            if (p?.type !== "tool-call" || !p.input || typeof p.input !== "object") continue;
            for (const key of ["content", "newString", "oldString", "patchText"]) {
              const v = p.input[key];
              if (typeof v === "string" && v.length > CFG.maskMinChars) {
                // Marqueur explicitement non-code : un petit modèle a tendance à recopier ce qu'il voit
                // dans ses anciens appels. harness-guard refuse toute écriture qui le contient.
                p.input = { ...p.input, [key]: `<<HARNESS-MASQUÉ : ${v.split("\n").length} lignes déjà écrites sur disque. CECI N'EST PAS DU CODE, NE PAS RECOPIER : relis le fichier avec read>>` };
              }
            }
          }
        }

        // 3. Mission épinglée + jauge.
        if (Array.isArray(e.system) && kind !== "compaction") {
          const block = pinnedBlock(e.sessionID);
          if (block) e.system.push({ type: "text", text: block });
          const after = estimate(e.system, e.messages);
          const ratio = after / CFG.contextTokens;
          if (ratio >= CFG.warnRatio) {
            // Texte constant par palier de 10 % : le prompt système ne change qu'au franchissement.
            const level = Math.floor(ratio * 10) * 10;
            if (warned.get(e.sessionID) !== level) { warned.set(e.sessionID, level); metric({ session: e.sessionID, warn: level }); }
            e.system.push({ type: "text", text: `[harness] Contexte au-delà de ${level} %. Termine l'étape en cours maintenant : lance la vérification du projet, enregistre une leçon utile avec oc-memo add si besoin, puis rends ton rapport final.` });
          }
          metric({ session: e.sessionID, kind, before, after, masked, pruned, results: results.length });
        }
        if (kind === "compaction" && Array.isArray(e.system)) {
          e.system.push({ type: "text", text: COMPACTION_TEMPLATE });
          const block = pinnedBlock(e.sessionID);
          if (block) e.system.push({ type: "text", text: block });
          metric({ session: e.sessionID, kind, before });
        }
      } catch (err) { metric({ error: String(err) }); }
    };

    await ctx.session.hook("context", (e: any) => handler(e, "context"));
    await ctx.session.hook("compaction", (e: any) => handler(e, "compaction"));
  },
};
