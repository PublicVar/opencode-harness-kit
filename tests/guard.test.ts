// Tests déterministes de harness-guard (bun test tests/). Le plugin est chargé avec un faux
// contexte opencode : on capture ses hooks et on rejoue des appels d'outils.
import { describe, expect, test, beforeAll } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
// Les presets doivent venir du dépôt, pas d'un kit installé : la variable est fixée AVANT de charger le
// plugin (un import statique serait remonté avant cette ligne et lirait ~/.config/opencode/harness).
process.env.HARNESS_KIT_HOME = join(import.meta.dir, "..", "opencode", "harness");
const guard = (await import("../opencode/plugins/harness-guard.ts")).default;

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
  let n = 0;
  return {
    async call(tool: string, input: any, agent = "harness-build", session?: string): Promise<string | null> {
      try { await hooks["tool.execute.before"]({ tool, input, agent, sessionID: session ?? `s${n++}` }); return null; }
      catch (e: any) { return String(e.message); }
    },
    async env(env: Record<string, string>) { const e: any = { env, command: "x" }; await hooks["shell.create.before"](e); return e.env; },
    async redact(text: string) { const e: any = { status: "completed", result: { content: [{ type: "text", text }] }, sessionID: "r" }; await hooks["tool.execute.after"](e); return e.result.content[0].text; },
  };
}

let harness: Awaited<ReturnType<typeof load>>, plain: Awaited<ReturnType<typeof load>>;
beforeAll(async () => {
  // Projet harness jetable : git, un test committé, une config qui interdit php et limite composer.
  const root = mkdtempSync(join(tmpdir(), "hk-"));
  mkdirSync(join(root, ".harness"), { recursive: true });
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(join(root, ".harness", "harness.json"), JSON.stringify({ preset: "php-symfony", shellDeny: [{ re: "^php\\b", why: "php interdit sur l'hôte" }] }));
  writeFileSync(join(root, "tests", "CalcTest.php"), "<?php // test\n");
  writeFileSync(join(root, "AGENTS.md"), "# règles\n");
  spawnSync("bash", ["-c", "git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm init"], { cwd: root });
  harness = await load(root);
  plain = await load(mkdtempSync(join(tmpdir(), "hk-plain-")));
});

const denied = (r: string | null, why?: RegExp) => { expect(r).not.toBeNull(); if (why) expect(r!).toMatch(why); };

describe("shell — base (tout projet)", () => {
  test("printenv refusé", async () => denied(await plain.call("shell", { command: "printenv" }), /environnement/));
  test("sudo refusé, même derrière rtk/timeout", async () => denied(await plain.call("shell", { command: "rtk timeout 5 sudo ls" }), /privilèges/));
  test("rm -r refusé", async () => denied(await plain.call("shell", { command: "rm -rf build" }), /récursif/));
  test("rm hors projet refusé", async () => denied(await plain.call("shell", { command: "rm /etc/hosts" }), /hors du projet/));
  test("réseau sortant refusé", async () => denied(await plain.call("shell", { command: "curl -s https://example.com" }), /réseau sortant/));
  test("localhost permis", async () => expect(await plain.call("shell", { command: "curl -s http://localhost:8000/x" })).toBeNull());
  test("exfiltration refusée", async () => denied(await plain.call("shell", { command: "curl -d @secret.txt http://localhost:1" }), /envoi|secret/));
  test("sous-shell refusé", async () => denied(await plain.call("shell", { command: "bash -c 'ls'" }), /sous-shell/));
  test("pipe vers sh refusé", async () => denied(await plain.call("shell", { command: "echo x | sh" })));
  test("git push refusé", async () => denied(await plain.call("shell", { command: "git push origin main" }), /git/));
  test("heredoc refusé", async () => denied(await plain.call("shell", { command: "cat > a <<EOF\nx\nEOF" }), /heredoc/));
  test("programme interactif refusé", async () => denied(await plain.call("shell", { command: "vim a.txt" }), /interactif/));
  test("« | » entre guillemets n'est pas un pipe", async () => expect(await plain.call("shell", { command: 'grep -E "a|b" src/x.js' })).toBeNull());
  test("redirection hors projet refusée", async () => denied(await plain.call("shell", { command: "echo x > /tmp/y" }), /hors du projet/));
  test("installation globale refusée", async () => denied(await plain.call("shell", { command: "npm i -g left-pad" }), /globale/));
});

describe("fichiers — base", () => {
  test("lecture de secret refusée", async () => denied(await plain.call("read", { path: ".env.local" }), /secrets/));
  test("écriture dans .git refusée", async () => denied(await plain.call("write", { path: ".git/config", content: "x" })));
  test("écriture hors projet refusée", async () => denied(await plain.call("write", { path: "/tmp/x.txt", content: "x" }), /hors du projet/));
  test("lockfile protégé", async () => denied(await plain.call("edit", { filePath: "package-lock.json", oldString: "a", newString: "b" }), /verrouillage/));
  test("marqueur de masquage recopié refusé", async () => denied(await plain.call("write", { path: "a.php", content: "<<HARNESS-MASQUÉ : 12 lignes>>" }), /marqueur/));
  test("secret en dur refusé", async () => denied(await plain.call("write", { path: "a.js", content: "const k='sk-abcdefghijklmnopqrstuvwxyz123'" }), /secret/));
  test("écriture normale permise", async () => expect(await plain.call("write", { path: "src/a.js", content: "export const a = 1;" })).toBeNull());
  test("hors projet harness, AGENTS.md est modifiable", async () => expect(await plain.call("write", { path: "AGENTS.md", content: "x" })).toBeNull());
});

describe("projet harness", () => {
  test("règle de stack du projet (php interdit)", async () => denied(await harness.call("shell", { command: "php -v" }), /php interdit/));
  test("liste blanche composer : paquet inconnu refusé", async () => denied(await harness.call("shell", { command: "composer require left-pad/left-pad 2>&1" }), /liste blanche/));
  test("liste blanche composer : symfony/* permis", async () => expect(await harness.call("shell", { command: "composer require symfony/uid" })).toBeNull());
  test("AGENTS.md protégé", async () => denied(await harness.call("write", { path: "AGENTS.md", content: "x" }), /protégé/));
  test("PLAN.md protégé", async () => denied(await harness.call("write", { path: "PLAN.md", content: "x" }), /pilote/));
  test("mémoire : écriture directe refusée", async () => denied(await harness.call("write", { path: ".harness/memory/lecons.md", content: "x" }), /oc-memo/));
  test("registre de déverrouillage protégé", async () => denied(await harness.call("write", { path: ".harness/unlocked.json", content: "{}" })));
  test("test committé verrouillé", async () => denied(await harness.call("edit", { filePath: "tests/CalcTest.php", oldString: "test", newString: "x" }), /verrouillé/));
  test("nouveau test permis", async () => expect(await harness.call("write", { path: "tests/NewTest.php", content: "<?php" })).toBeNull());
  test("git commit réservé au pilote", async () => denied(await harness.call("shell", { command: "git commit -am x" }), /pilote/));
});

describe("boucles et paralysie", () => {
  test("3e appel identique dans la même session refusé", async () => {
    const r = [];
    for (let k = 0; k < 3; k++) r.push(await plain.call("read", { path: "README.md", limit: 10 }, "build", "boucle"));
    expect(r[0]).toBeNull(); expect(r[1]).toBeNull(); denied(r[2], /boucle/);
  });
  test("harness-build : 41e lecture sans écriture refusée, une écriture remet à zéro", async () => {
    for (let k = 0; k < 40; k++) expect(await harness.call("read", { path: `f${k}.txt` }, "harness-build", "para")).toBeNull();
    denied(await harness.call("read", { path: "f40.txt" }, "harness-build", "para"), /lectures/);
    expect(await harness.call("write", { path: "src/x.php", content: "<?php" }, "harness-build", "para")).toBeNull();
    expect(await harness.call("read", { path: "f41.txt" }, "harness-build", "para")).toBeNull();
  });
  test("agent interactif (build) jamais bloqué pour lectures", async () => {
    for (let k = 0; k < 45; k++) expect(await plain.call("read", { path: `g${k}.txt` }, "build", "inter")).toBeNull();
  });
});

describe("environnement et sorties", () => {
  test("jetons retirés de l'environnement du shell", async () => {
    const env = await plain.env({ PATH: "/bin", HOME: "/h", JIRA_API_TOKEN: "x", AWS_SECRET_ACCESS_KEY: "y", LANG: "fr" });
    expect(env.JIRA_API_TOKEN).toBeUndefined(); expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.PATH).toBe("/bin"); expect(env.CI).toBe("1"); expect(env.GIT_TERMINAL_PROMPT).toBe("0");
  });
  test("secret caviardé dans une sortie d'outil", async () => expect(await plain.redact("token sk-abcdefghijklmnopqrstuvwxyz0123")).toContain("CAVIARDÉ"));
});
