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
| `sources` | ci | fiche `docs/sources/*.md` : citation introuvable mot pour mot dans la page lue (cache ou `docs/sources/pages/`), valeur absente de sa citation, page jamais lue, source secondaire (`research.requireOfficial`), adresse privée, fait important des notes (`N3!`) ni repris ni écarté avec raison. Aucun réseau |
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

## 3. Chercher dans les sources : `oc-harness research`

But : appuyer le besoin sur des règles publiques (barème fiscal, norme, documentation officielle) sans donner le
web aux agents qui codent, et sans croire le modèle sur parole.

**Un seul agent lit le web.** `harness-research` ne fait que lire (`oc-fetch`) et écrire ses notes
(`.harness/research/<sujet>/notes.md`) et la fiche (`docs/sources/<sujet>.md`). Le garde-fou refuse toute autre
commande à cet agent, refuse `oc-fetch` et les outils web d'opencode (`webfetch`, `websearch`) aux autres agents
du harness, et protège le cache des pages (`.harness/cache/`) et les pages figées (`docs/sources/pages/`).
Une page piégée (« ignore tes instructions… ») ne peut donc, au pire, que fausser une note, et la gate la refuse.

**Lecture libre, confiance par familles de domaines.** `oc-fetch` lit tout site public mais jamais une adresse
locale ou privée (contrôle à la résolution DNS de chaque connexion, redirections comprises : pas de lecture de
`localhost`, du serveur de modèle ou de `169.254.169.254`). Chaque source est classée `officielle` si son domaine
est dans une famille de `research.trusted` (`gouv.fr`, `europa.eu`, `gov`, `php.net`…), sinon `secondaire`.
Une source secondaire est une piste ; l'humain peut valider un domaine : `oc-harness trust bofip.impots.gouv.fr`.

**Découpe selon la structure, pas selon une taille.** `oc-fetch <url>` rend le plan de la page (titres numérotés,
taille de chaque section en tokens). `--section 1.2` rend la section entière avec ses sous-sections ; au-delà de
`research.maxSectionTokens` (2 500), son texte propre puis son sous-plan, jamais une coupe arbitraire ; un tableau
n'est jamais coupé. `--find "mots"` dit quelles sections contiennent tous les mots. Les PDF sont lus par page
(`pdftotext`, en ordre de lecture : sur deux colonnes, la mise en page conservée entrelacerait les lignes et
couperait les phrases, donc les citations).

**Plusieurs passes, un fichier de notes comme mémoire.** Chaque passe est une session opencode neuve (petit
contexte) qui reprend les notes : exploration, puis approfondissement de « ## À creuser ». Après chaque passe, le
pilote vérifie les notes sans réseau (citation retrouvée dans la page en cache, valeur dans la citation, source
officielle) et renvoie la liste des notes à reprendre. Il arrête d'explorer quand une passe n'ajoute aucun fait
vérifié (ou après `research.passes`). Vient la synthèse : la fiche ne reprend que des faits vérifiés, sans changer
citation ni valeur ; un fait important (`N3!`) est repris ou écarté avec raison. La gate `sources` juge la fiche ;
un refus est renvoyé à l'agent avec les erreurs exactes (2 fois au plus). Les pages citées sont alors figées dans
`docs/sources/pages/` : la gate se revérifie partout, hors ligne. L'humain relit la fiche et la committe ; les autres
agents la lisent comme n'importe quel document du projet.

**Les autres agents demandent, le pilote cherche.** Toute mission (tâche, oracle, plan, besoin) rappelle :
pas d'internet, voici les fiches vérifiées de `docs/sources/` (le pilote les ajoute d'office aux documents de
référence) ; s'il manque un fait externe, ne pas le deviner mais écrire une ligne seule
`SOURCE MANQUANTE : <question précise>` et s'arrêter. Un petit modèle ne s'y tient pas toujours : le pilote
reconnaît aussi la demande en citation (`>`), en puce, numérotée, en gras ou en code, lit en plus le document de
besoin pendant `oc-harness spec` (la demande y est parfois écrite à tort), traite toutes les demandes d'un tour et
compte pour une seule deux formulations d'une même question (l'une prolonge l'autre). Une `SOURCE MANQUANTE`
restée dans le besoin est un point à préciser pour `spec-clarity` : `oc-harness plan` refuse de planifier. Le gabarit `AGENTS.md` et les refus du garde-fou
(`oc-fetch`, outils web) disent la même chose. Le pilote lit cette ligne, lance la recherche sur la question
(fiche `docs/sources/auto-<question>.md`), puis reprend la MÊME conversation opencode (`opencode run --session`)
avec la fiche : l'agent garde ses lectures et son raisonnement, le serveur réutilise le préfixe déjà calculé, et
le travail déjà écrit n'est ni mis de côté ni refait. La pause n'est pas un échec : elle ne coûte pas d'essai, et
la règle « session neuve à chaque essai » reste pour les vrais échecs. Si la reprise échoue (session introuvable,
erreur), le pilote ouvre une session neuve dont la carte liste les fichiers déjà modifiés et le rapport de l'agent
au moment de la pause, avec la consigne de continuer sans refaire. Une même question n'est cherchée qu'une fois par lancement, et `research.autoMax` (3) borne
le nombre de recherches ; `research.auto: false` les coupe. Si rien de vérifiable n'est trouvé, l'agent reprend
sans la fiche, avec consigne de ne rien inventer et d'écrire son hypothèse.
Une fiche demandée par un agent porte une section `## Réponse` : les faits (F2…) qui répondent à la question, ou
`NON TROUVÉE`. La gate vérifie que les faits cités existent ; le pilote ne transmet la fiche comme réponse que si
elle en cite au moins un. Sinon l'agent apprend qu'aucun fait vérifié ne répond : il ne doit pas inventer la valeur.
Une fiche écrite en plus de celle demandée est vérifiée ; refusée, elle quitte `docs/sources/` (copie rangée avec
les notes). Les notes de travail et le cache des pages (non vérifiés) sont illisibles pour les autres agents.
La fiche sert tout de suite (elle a passé la gate `sources`) et part dans le commit de la tâche ; l'humain la relit
ensuite : elle est listée dans `.harness/a-relire.md`, en fin de lancement et par `oc-harness status`.
La recette ne déclenche pas de recherche : un fait externe absent des fiches y est un écart à signaler.

## 4. Les modèles par rôle

Chaque rôle d'agent (`research`, `spec`, `build`, `planner`, `critic`, `oracle`, `recette`) peut tourner sur un modèle différent.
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

## 5. Outils

| Outil | Rôle |
|---|---|
| `oc-help` / `oc-help <commande>` | toutes les commandes du kit / le mode d'emploi d'une commande (lu dans l'en-tête de l'outil) |
| `oc-harness spec [--from notes.md] [--auto]` | entretien qui écrit le besoin au format attendu |
| `oc-harness research "sujet" [--url U]… [--passes N]` | recherche documentaire en plusieurs passes, fiche vérifiée |
| `oc-harness trust <domaine>` | l'humain valide un domaine comme source officielle (projet) |
| `oc-fetch search "…"` / `oc-fetch <url> [--section ID \| --find "…"]` | lecture web structurée (agent documentaliste) |
| `oc-gate list` | gates résolues (preset + projet) : niveau, rapport, condition, commande |
| `oc-gate <nom>…` | lance des gates ; un type couvre ses variantes (`oc-gate lint`) |
| `oc-gate --level edit\|quick\|full\|ci [--files a,b]` | lance les gates jusqu'à un niveau |
| `oc-gate --record` | fige la référence de `test-integrity` (humain ou pilote ; refusé aux agents) |
| `oc-verify [quick\|ci]` | porte de qualité = `oc-gate --level full` (ou quick, ci) |
| `oc-doctor [--smoke] [--model P/M]` | outils, gates exigées par le profil, modèles (local, connu, joignable, contexte serveur), versions |
| `oc-harness models` | modèle retenu par rôle |

Chaque vérification écrit ses compteurs dans `.harness/out/metrics.json` et ajoute une ligne à
`.harness/logs/gates.jsonl` (statut de chaque gate, tests, couverture) : de quoi mesurer le harness lui-même.

## 6. Compatibilité

- Les `checks` de l'ancien format restent lus (gates de rapport `exit`, ou `empty` avec `okIfEmpty`).
- Un projet dont `verify.full` est sa propre commande (`bin/verify`) la garde ; les gates `edit` s'appliquent
  quand même. Si les outils tournent dans un conteneur, surcharger `gates.syntax` (et les autres) par les
  wrappers du projet, par exemple `bin/php -l`.
- `modelUrl` / `HARNESS_MODEL_URL` forcent toujours l'URL du contrôle de serveur.

## 7. Essai réel (17 décembre 2026)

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

### Recherche documentaire (18 décembre 2026)

`oc-harness research "Barème de l'impôt sur le revenu 2026 (revenus 2025) : tranches et taux, seuils de la décote"`,
sans URL de départ, modèle local `unsloth/qwen4-moe`, projet vierge :

- 4 passes d'exploration (notes : 12, puis 19, 21, 22 faits vérifiés ; les faits à reprendre renvoyés au modèle
  passent de 5 à 0 entre la 1re et la 3e passe), une synthèse acceptée du premier coup par la gate `sources` ;
- fiche de 22 faits, tous de sources officielles (service-public.gouv.fr, bofip.impots.gouv.fr), 5 pages figées
  (80 Ko) ; tranches, décote (897 € et 1 483 €, 45,25 %, seuils 1 982 € et 3 277 €) et exemple à 30 000 €
  (2 103,99 €) identiques à la référence établie à la main pour le simulateur de la compétition ;
- fautes attrapées sans modèle : valeur absente de sa citation (numéro de loi, taux marginal pris ailleurs),
  citations recousues ; le modèle les a corrigées ou écartées avec raison dans « ## Écartés » ;
- une page lue contenait une coquille : citation non retrouvée, fait écarté, la règle venant d'une autre page ;
- 16 appels refusés par le garde-fou (commandes hors liste) ; deux causes corrigées depuis : `2>&1` était
  découpé comme une commande « 1 », `echo` et `sed -n` sont permis au documentaliste. La 4e passe n'apportait
  qu'un fait : l'exploration s'arrête désormais aussi quand rien n'est à reprendre ni « À creuser ».
- Durée : environ 45 minutes (passes de 5 à 15 minutes sur ce modèle).

### Source manquante pendant une tâche (18 décembre 2026)

Projet vierge, une tâche : écrire le plafond 2026 de l'avantage par demi-part de quotient familial, chiffre
absent du projet. Modèle local `unsloth/qwen4-moe`. Le constructeur a cherché dans le projet et dans la mémoire,
n'a pas deviné, et a écrit `SOURCE MANQUANTE : …` ; le pilote a lancé la recherche (2 passes, 10 faits vérifiés,
fiche de 9 faits officiels tirés de BOFiP), puis relancé l'essai 1 avec la fiche : `1807` écrit, porte verte du
premier coup, valeur identique à la référence établie à la main. Le commit de la tâche avait échoué en silence
(environnement d'essai sans identité git) : le pré-vol vérifie désormais l'identité git, et un commit impossible
est signalé.

### Reprise après une pause (18 décembre 2026)

Tâche en deux livrables (un texte sur le principe du plafonnement, le montant du plafond), modèle local.
Premier essai : l'agent écrit `SOURCE MANQUANTE` puis un rapport de plusieurs lignes ; le pilote ne lisait que les
6 dernières lignes et a compté l'essai comme un échec (corrigé : tout le dernier message est lu). Deuxième essai :
pause vue, recherche, reprise de la même session (même id de session dans les deux journaux), livrable écrit avant
la pause conservé, porte verte. Mais la fiche ne contenait pas le montant : la citation tirée d'un PDF sur deux
colonnes était introuvable (lignes entrelacées par `pdftotext -layout`), et l'agent avait pris la valeur, juste,
dans les notes non vérifiées du documentaliste. Corrigés : PDF lus en ordre de lecture, notes et cache illisibles
pour les autres agents, section `## Réponse` exigée pour une recherche demandée par un agent, fiche écrite en plus
vérifiée (retirée si refusée). Nouvel essai sur un projet neuf : pause vue dès l'essai 1, fiche de 13 faits dont
`1 807 €` cité depuis le PDF officiel, `## Réponse` qui cite ce fait et dit `NON TROUVÉE` pour la partie non
sourcée, reprise de la même session, porte verte à l'essai 1, `1807` écrit.

## 8. Pistes non faites

- Rejeter l'édition invalide (restaurer le fichier) au lieu de seulement la signaler.
- `oc-context` : carte des symboles (~1K tokens) précalculée par tâche ; `oc-bench` : rejouer les tâches
  passées (pass^k, tokens, taux de cache) pour comparer deux réglages du harness ou deux modèles.
- Agent `harness-review` (relecture du diff seul, en contexte neuf, à titre de conseil).
- Escalade automatique vers un modèle plus gros après échec de la porte (cascade).
