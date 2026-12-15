// harness-memory (harness-kit) : mémoire persistante entre sessions, à deux portées :
//   projet (.harness/memory/) et machine (~/.config/opencode/harness/memory/, leçons transverses).
//
//   - Injection : à la première requête d'une session, le bloc produit par
//     `oc-memo inject <carte>` (faits + leçons PERTINENTES pour la tâche + journal)
//     est épinglé dans le prompt système. Figé pour la session : cache KV préservé.
//   - Capture au bon moment : quand une vérification (bin/verify, bin/phpunit, bin/console lint)
//     repasse au vert après un échec dans la même session, le harness ajoute à la sortie une
//     invitation à consigner la leçon. Le modèle a alors la cause et le correctif sous les yeux.
//   - Écriture : uniquement via oc-memo (validation, anti-secret, dédoublonnage) ; l'écriture
//     directe dans .harness/memory/ est refusée par harness-guard.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
// @ts-ignore — module ESM partagé
import { KIT_HOME, loadConfig } from "../harness/lib/config.mjs";

// Commandes de vérification : celles de la config du projet + les classiques de chaque écosystème.
const VERIFY_BASE = /(^|\s|\/)(oc-verify|verify|phpunit|pytest|jest|vitest|cargo test|go test|npm (run )?test|composer test|console\s+lint:|ruff|mypy|phpstan|eslint|tsc)\b/;

export default {
  id: "harness-memory",
  async setup(ctx: any) {
    const ROOT: string = ctx?.location?.directory ?? process.cwd();
    const cfg = loadConfig(ROOT);
    const MEMO = join(KIT_HOME, "bin", "oc-memo");
    const verifyCmds = [cfg.verify?.full, cfg.verify?.quick].filter(Boolean).map((c: string) => c.split(" ")[0]);
    const isVerify = (cmd: string) => VERIFY_BASE.test(cmd) || verifyCmds.some((c: string) => cmd.includes(c));
    const blocks = new Map<string, string>();
    const lastFailure = new Map<string, string>(); // session -> première ligne d'erreur

    function inject(sessionID: string): string {
      if (blocks.has(sessionID)) return blocks.get(sessionID)!;
      let out = "";
      if (existsSync(MEMO)) {
        const task = process.env.HARNESS_TASK;
        const r = spawnSync("node", [MEMO, "inject", ...(task && existsSync(task) ? [task] : [])], { cwd: ROOT, encoding: "utf8", timeout: 5000 });
        out = (r.stdout ?? "").trim();
      }
      blocks.set(sessionID, out);
      return out;
    }

    await ctx.session.hook("context", async (e: any) => {
      try {
        const block = inject(e.sessionID);
        if (block && Array.isArray(e.system)) e.system.push({ type: "text", text: block });
      } catch {}
    });

    await ctx.tool.hook("execute.after", async (e: any) => {
      try {
        if (String(e?.tool) !== "shell") return;
        const cmd = String(e?.input?.command ?? "");
        if (!isVerify(cmd)) return;
        const exit = e.result?.metadata?.exit ?? (e.status === "error" ? 1 : 0);
        const text = (e.result?.content ?? []).map((p: any) => p?.text ?? "").join("\n");
        if (exit !== 0) {
          const first = text.split("\n").find((l: string) => /FAIL|Error|Erreur|Exception|failed/i.test(l)) ?? "";
          if (!lastFailure.has(e.sessionID)) lastFailure.set(e.sessionID, first.trim().slice(0, 160));
          return;
        }
        const prev = lastFailure.get(e.sessionID);
        if (prev === undefined || e.status !== "completed") return;
        lastFailure.delete(e.sessionID);
        e.result = {
          ...e.result,
          content: [...(e.result.content ?? []), {
            type: "text",
            text: `\n[harness] Vérification repassée au vert après l'échec « ${prev} ». Si la cause n'était pas évidente, consigne-la en UNE commande : oc-memo add lecon "<symptôme> -> <correctif>"`,
          }],
        };
      } catch {}
    });
  },
};
