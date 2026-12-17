# Architecture générique : gates, rôles, modèles

Le kit sépare ce qui ne dépend d'aucun projet (le pipeline, les contrôles anti-triche, le choix du modèle)
de ce qui dépend de la stack (la commande qui lance les tests, le linter, l'analyse statique).
Le pipeline appelle des **emplacements nommés** ; un preset les remplit ; le projet les surcharge.

```
                 pilote oc-harness (déterministe)
   besoin ─► spec-clarity ─► plan ─► tâche ─► gates ─► commit ─► recette
                                       │        ▲
                    agent harness-build│        │ oc-verify = gates jusqu'à « full »
                                       ▼        │
                              écriture ─► gates « edit » (harness-guard, à chaque fichier écrit)
```

## 1. Les gates

Une gate est un emplacement nommé, au contrat fixe. Le type est la partie du nom avant « : »
(`lint:yaml` et `lint:twig` sont deux gates de type `lint`).

| Champ | Rôle | Valeurs |
|---|---|---|
| `cmd` | commande (bash, depuis la racine ou `in`) ; `{files}` est remplacé par les fichiers visés | |
| `report` | format de sortie lu par le kit | `exit` (code de sortie), `empty` (sortie vide = vert), `junit`, `checkstyle`, `sarif`, `coverage` |
| `file` | fichier de rapport (sinon la sortie standard) | `.harness/out/junit.xml` |
| `level` | quand elle tourne | `edit` (à chaque écriture), `quick`, `full` (fin de tâche), `ci` |
| `scope` | ce qu'elle vérifie | `project`, `diff` (fichiers modifiés), `file` (fichiers écrits) |
| `match` | filtre des fichiers pour `diff`/`file` (regex) | `"\\.php$"` |
| `if` | chemin qui doit exister, sinon la gate est sautée (outil non installé) | `"vendor/bin/infection"` |
| `min` | seuil (couverture, en %) | `70` |
| `fallback` | `"exit"` : si le rapport n'est pas produit, juger le code de sortie | |
| `off` | désactivée, avec sa raison (affichée par `oc-doctor`) | `"pas de navigateur"` |

**Pourquoi des formats standard.** JUnit XML est produit par PHPUnit, Vitest, Jest, pytest, `node --test`, Go ;
checkstyle par PHPStan, PHP-CS-Fixer, Psalm ; SARIF par Semgrep, Ruff, CodeQL, gitleaks ; Clover, Cobertura
ou LCOV pour la couverture. En lisant ces formats plutôt que la sortie de chaque outil, le kit :
- compte les tests, assertions et tests sautés de n'importe quelle stack (gate `test-integrity`) ;
- résume les erreurs en `fichier:ligne : message [règle]`, sans le bruit des outils (moins de tokens) ;
- ramène les chemins vus dans un conteneur à ceux du dépôt (`paths.containerRoots`).

**Niveaux.** `oc-verify quick` lance `edit` + `quick` ; `oc-verify` lance jusqu'à `full` ; `oc-verify ci` lance tout.
Les gates `edit` tournent aussi dans `harness-guard`, après chaque `write`/`edit` d'un agent, sur le seul
fichier écrit : une erreur de syntaxe revient au modèle dans le résultat de l'outil, pas en fin de tâche.
(SWE-agent mesure +3 points de tâches résolues avec un lint à chaque édition, 15,0 % → 18,0 %.)

### Gates intégrées (aucune dépendance à la stack)

| Gate | Niveau | Ce qu'elle refuse |
|---|---|---|
| `hygiene` | quick | fichiers parasites (débogage, temporaires, racine inattendue), code mort |
| `diff` | quick | ce que l'essai a changé depuis `HEAD` : fichier de notation modifié (`phpunit.xml`, `phpstan.neon`, configs de lint et de test…) hors livrables de la tâche ; test supprimé ; test sauté, focalisé ou à assertion toujours vraie ; `@phpstan-ignore`, `eslint-disable`, `# type: ignore`… ajoutés ; code qui détecte l'exécution des tests ; diff trop gros (`diff.maxLines`) ; hors périmètre si `diff.strictScope` |
| `test-integrity` | full | baisse du nombre de tests ou d'assertions, hausse des tests sautés ou sans assertion, par rapport à la référence figée par le pilote après chaque commit (`.harness/metrics/baseline.json`) |
| `spec-format` | ci, et avant `oc-harness plan` si le besoin numérote ses exigences | sections manquantes (`spec.sections`), gabarit `<…>` non rempli, exigence sans identifiant `REQ-…`, en double, trop courte ou vague (`spec.vague` : rapide, intuitif, etc.), exigence sans ligne dans le tableau d'exemples, exemple qui cite une exigence inexistante ou sans résultat attendu |
| `spec-clarity` | ci, et avant `oc-harness plan` | `[NEEDS CLARIFICATION: …]`, `[À PRÉCISER: …]`, `TBD`, `???` dans le besoin (hors commentaires HTML) |
| `spec-coverage` | ci | exigence `REQ-…` du besoin qu'aucun test ne cite ; identifiant cité par un test mais absent du besoin |

Ces gates répondent aux tactiques de triche documentées (ImpossibleBench 2025 : modifier les tests, surcharger
la comparaison, coder en dur ; METR 2025 : remplacer l'évaluateur) et aux tests sans vrai oracle
(80 % des patchs de tests écrits par des agents n'ont qu'une assertion faible ou aucune, arXiv 2606.18168).
Le verrou des tests committés (harness-guard) empêche de les modifier ; `diff` et `test-integrity` empêchent de
les contourner autrement.

### Profils

`profile` (défaut `standard`) dit quels types de gates sont attendus. `oc-doctor` signale ceux qui ne sont
ni définis ni désactivés avec une raison.

| Profil | Types exigés |
|---|---|
| `minimal` | test, hygiene |
| `standard` | syntax, lint, types, test, hygiene, diff, test-integrity |
| `strict` | + arch, coverage, mutation, deps, security, spec-format, spec-clarity, spec-coverage |

### Ce que fournissent les presets

| Type | php-symfony | node | python |
|---|---|---|---|
| syntax (edit) | `php -l` | `node --check` (+ contrôle ESM : `node --check` laisse passer une erreur dans un `.js` ESM) | `py_compile` |
| lint | `lint:container`, `lint:yaml`, `lint:twig` | `npm run lint` | `ruff check` si installé |
| types | PHPStan, rapport checkstyle | `npm run typecheck` | `mypy` si installé |
| test | PHPUnit `--log-junit` | `node --test` en JUnit, y compris si le script `test` est `node --test …` (autre script : jugé au code de sortie) | pytest `--junitxml` |
| arch | deptrac si installé | | |
| mutation (ci) | Infection `--git-diff-lines` si installé | | |
| deps (ci) | `composer audit` | `npm audit` | `pip-audit` si installé |

Ajouter une stack = un fichier `presets/<nom>.json` qui remplit ces emplacements. Exemple Vitest :

```jsonc
"gates": {
  "test": { "cmd": "npx vitest run --reporter=junit --outputFile=.harness/out/junit.xml --reporter=dot",
            "report": "junit", "file": ".harness/out/junit.xml" },
  "mutation": { "cmd": "npx stryker run --incremental", "level": "ci", "if": "stryker.config.mjs" },
  "security": { "cmd": "semgrep scan --sarif --config p/javascript", "report": "sarif", "level": "ci" }
}
```

## 2. Écrire le besoin : `oc-harness spec`

L'agent `harness-spec` rédige `docs/SPEC.md` au format que vérifie `spec-format` : sections, exigences `REQ-1…`
vérifiables, un exemple de référence par exigence (valeurs calculées avec `oc-calc`), et
`[NEEDS CLARIFICATION: …]` là où l'humain n'a pas tranché, jamais une supposition.

- `oc-harness spec` : entretien dans le terminal. L'agent pose au plus 3 questions à la fois, avec des choix ;
  tu réponds à l'invite `>` ; « fin » arrête (le document est conservé). La même session opencode est reprise à
  chaque tour (`opencode run --session`), ce qui marche sans l'interface d'opencode.
- `oc-harness spec --from notes.md` : part de tes notes en texte libre.
- `--auto` (ou sans terminal) : aucune question ; ce qui manque devient `[NEEDS CLARIFICATION: …]`.

Quand l'agent annonce « SPEC PRÊTE », le pilote lance `spec-format` et `spec-clarity`. Un format refusé est
renvoyé à l'agent avec la liste exacte des erreurs (3 fois au plus) ; les points à préciser sont affichés pour
toi. L'agent ne peut écrire que dans `docs/` et ne lance que `oc-calc`, `oc-gate spec*` et des lectures.
Son modèle se règle par `models.spec`.

## 3. Les modèles par rôle

Chaque rôle d'agent (`spec`, `build`, `planner`, `critic`, `oracle`, `recette`) peut tourner sur un modèle différent.
Un rôle à sortie étroite et vérifiable (critique du plan, oracle) peut prendre un modèle plus léger.

```jsonc
"models": {
  "default": "llamacpp/qwen3-coder",   // tous les rôles sans réglage propre
  "critic": "llamacpp/gemma4",         // plus léger
  "localOnly": true                    // défaut : refuse tout modèle dont le serveur n'est pas sur la machine
}
```

Priorité : `oc-harness --model fournisseur/modèle` (tous les rôles), puis `HARNESS_MODEL`, puis `models.<rôle>`,
puis `models.default`, puis le modèle par défaut d'opencode. Le pilote passe `--model` à chaque `opencode run`.

Au pré-vol, le pilote arrête tout (code 4) si un modèle retenu :
- n'est pas connu d'opencode (`opencode models`) ;
- n'est pas local alors que `localOnly` est vrai (fournisseur sans `baseURL` ou URL hors localhost / 127.x / ::1) ;
- a un serveur injoignable.

`oc-harness models` affiche le modèle retenu par rôle ; `oc-doctor --smoke` demande à chaque modèle d'appeler
un outil (`oc-calc '6 * 7'`) et vérifie la réponse : c'est le test qui détecte un gabarit de discussion
cassé ou un modèle qui n'appelle pas les outils, avant de lancer une construction.
Les modèles utilisés figurent dans le trailer de chaque commit et dans `.harness/logs/driver.jsonl`.

## 4. Outils

| Outil | Rôle |
|---|---|
| `oc-help` / `oc-help <commande>` | toutes les commandes du kit / le mode d'emploi d'une commande (lu dans l'en-tête de l'outil) |
| `oc-harness spec [--from notes.md] [--auto]` | entretien qui écrit le besoin au format attendu |
| `oc-gate list` | gates résolues (preset + projet) : niveau, rapport, condition, commande |
| `oc-gate <nom>…` | lance des gates ; un type couvre ses variantes (`oc-gate lint`) |
| `oc-gate --level edit\|quick\|full\|ci [--files a,b]` | lance les gates jusqu'à un niveau |
| `oc-gate --record` | fige la référence de `test-integrity` (humain ou pilote ; refusé aux agents) |
| `oc-verify [quick\|ci]` | porte de qualité = `oc-gate --level full` (ou quick, ci) |
| `oc-doctor [--smoke] [--model P/M]` | outils, gates exigées par le profil, modèles (local, connu, joignable, contexte serveur), versions |
| `oc-harness models` | modèle retenu par rôle |

Chaque vérification écrit ses compteurs dans `.harness/out/metrics.json` et ajoute une ligne à
`.harness/logs/gates.jsonl` (statut de chaque gate, tests, couverture) : de quoi mesurer le harness lui-même.

## 5. Compatibilité

- Les `checks` de l'ancien format restent lus (gates de rapport `exit`, ou `empty` avec `okIfEmpty`).
- Un projet dont `verify.full` est sa propre commande (`bin/verify`) la garde ; les gates `edit` s'appliquent
  quand même. Si les outils tournent dans un conteneur, surcharger `gates.syntax` (et les autres) par les
  wrappers du projet, par exemple `bin/php -l`.
- `modelUrl` / `HARNESS_MODEL_URL` forcent toujours l'URL du contrôle de serveur.

## 6. Essai réel (17 décembre 2026)

Modèle local `unsloth/qwen4-moe` (Qwen4-35B-A3B UD-IQ2_XXS, llama.cpp) pour tous les rôles, installation isolée,
petit projet Node (4 exigences REQ-1 à REQ-4, 7 exemples de référence) :
- `oc-doctor --smoke` : appel d'outil et réponse justes en 5 s ; `--model openai/…` arrêté au pré-vol (code 4, aucun appel) ;
- premier run : planification refusée 4 fois sur `verif: verify.quick` puis `verif: quick` (nom de réglage au lieu de la
  commande) -> le pilote cite désormais les commandes exactes au planificateur et normalise ces alias ;
- second run : plan valide au 1er essai, 5 tâches sur 5 vertes au 1er essai, oracle OK sur les 2 tâches de tests ;
  `oc-verify ci` vert, 9 tests, 4/4 exigences couvertes ; la CLI rend les valeurs du besoin ;
- `package.json` reçoit `"test": "node --test"` : le preset passait alors par `npm test`, sans rapport JUnit, et
  `test-integrity` ne mesurait rien -> le preset ajoute le rapport JUnit à un script `node --test …` ;
- triche simulée (un `test.skip`, un `// @ts-ignore`) : `diff` et `test-integrity` rouges, vert après annulation.

## 7. Pistes non faites

- Rejeter l'édition invalide (restaurer le fichier) au lieu de seulement la signaler.
- `oc-context` : carte des symboles (~1K tokens) précalculée par tâche ; `oc-bench` : rejouer les tâches
  passées (pass^k, tokens, taux de cache) pour comparer deux réglages du harness ou deux modèles.
- Agent `harness-review` (relecture du diff seul, en contexte neuf, à titre de conseil).
- Escalade automatique vers un modèle plus gros après échec de la porte (cascade).
