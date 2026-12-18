# opencode-harness-kit

[English](README.md) · **Français**

Un harness pour [opencode](https://opencode.ai) qui fait construire du logiciel fiable par un **petit modèle
local**. Testé avec Qwen4-35B-A3B quantifié en 2 bits sur une carte de 12 Go ; il marche aussi avec un modèle
plus fort.

**Principe : le modèle propose, des mécanismes déterministes décident.**
- Une porte de qualité décide si une tâche est finie.
- Un oracle indépendant décide si un test est juste.
- Une recette en boîte noire décide si le logiciel répond au besoin.
- Des garde-fous codés, pas des consignes, décident de ce qui est permis.

Résultats sur le projet d'origine, un simulateur d'impôt en Symfony écrit de bout en bout par le petit
modèle :
- 23 tâches sur 23 terminées au vert ;
- 108 tests ;
- −64 % de tokens envoyés au modèle ;
- aucune session au-delà de 64K tokens de contexte.

Le détail est dans [`docs/ETUDE-DE-CAS.md`](docs/ETUDE-DE-CAS.md).

![Déroulé d'un projet](docs/diagrams/harness-run.png)

## Prérequis

- Linux ou macOS (sous Windows : WSL).
- [opencode](https://opencode.ai) **v2** : le kit écrit la config v2 (`agents`, `permissions`) ; testé avec la v2.5.1.
- Node.js ≥ 22, `git`, `curl`.
- Un modèle configuré dans opencode, local (llama.cpp, Ollama…) ou distant.
- [Bun](https://bun.sh), seulement pour lancer les tests.

## Installation

```bash
git clone https://github.com/PublicVar/opencode-harness-kit.git
cd opencode-harness-kit
node install.mjs --dry-run   # montre ce qui serait fait
node install.mjs             # installe (idempotent ; sauvegarde la config avant toute modification)
```

Ou en une ligne : le script clone le dépôt dans `~/.local/share/opencode-harness-kit` puis lance l'installeur.

```bash
curl -fsSL https://raw.githubusercontent.com/PublicVar/opencode-harness-kit/main/install.sh | sh
```

| Action | Commande |
|---|---|
| Mettre à jour | `git pull && node install.mjs` (ou relancer la ligne `curl`) |
| Désinstaller | `node install.mjs --uninstall` : retire le kit et restaure la config ; la mémoire machine est conservée |
| Tester les garde-fous | `bun test tests/` (38 tests déterministes) |

Variables d'environnement :
- `OPENCODE_CONFIG_HOME` : dossier de config d'opencode (défaut `~/.config/opencode`) ;
- `HARNESS_BIN_DIR` : dossier des liens vers les outils (défaut `~/.local/bin`, qui doit être dans le `PATH`).

### Ce qui est installé

| Où | Quoi |
|---|---|
| `~/.config/opencode/plugins/` | `harness-guard.ts`, `harness-context.ts`, `harness-memory.ts`, chargés par toute instance d'opencode |
| `~/.config/opencode/opencode.jsonc` | 7 agents (`harness-research`, `-spec`, `-build`, `-planner`, `-critic`, `-oracle`, `-recette`) et les permissions des outils `oc-*`, entre marqueurs `>>> harness-kit`. Le reste de la config n'est pas touché ; le fichier est créé s'il n'existe pas. |
| `~/.config/opencode/harness/` | outils, bibliothèque de config, presets, gabarits, mémoire machine, journaux hors projet |
| `~/.local/bin/` | liens `oc-harness`, `oc-verify`, `oc-gate`, `oc-doctor`, `oc-help`, `oc-fetch`, `oc-memo`, `oc-calc`, `oc-probe`, `oc-live` |

Une sauvegarde horodatée de la config est faite à chaque installation (`~/.config/opencode/backup-harness-*`).

## Deux niveaux d'action

### Dans toute session opencode, même hors projet harness

**Garde-fous de base :**
- aucun accès hors du projet ;
- secrets illisibles ;
- plan de contrôle protégé : `.opencode/`, `.git/`, fichiers de verrouillage, dépendances ;
- commandes shell analysées segment par segment. Sont bloqués : privilèges, effacement disque, réseau sortant, exfiltration, sous-shells, programmes interactifs, git destructif, installations globales ;
- environnement du shell assaini, sans aucun jeton hérité ;
- secrets caviardés dans les sorties ;
- détection des boucles.

**Contexte :** les vieilles sorties d'outils sont masquées et les raisonnements élagués, par lots, pour rester compatibles avec le cache KV du serveur.

**Mémoire :** les leçons de la machine (`oc-memo --global`) sont injectées dans le contexte.

### Dans un projet harness piloté par `oc-harness`

Un projet harness est un projet qui contient `.harness/harness.json`. Le pilote y ajoute :
- une boucle externe : une session neuve par tentative, carte de tâche épinglée, outils inutiles retirés ;
- une porte de qualité faite de **gates** nommées et indépendantes de la stack (syntax, lint, types, test…) que le preset remplit, plus des gates intégrées contre la triche sur les tests (`diff`, `test-integrity`) et contre un besoin mal formé, flou ou non testé (`spec-format`, `spec-clarity`, `spec-coverage`) ;
- un agent d'entretien (`oc-harness spec`, agent `harness-spec`) qui écrit le besoin dans ce format avec toi ;
- un documentaliste (`oc-harness research`, agent `harness-research`) qui cherche dans les sources web et rend une fiche
  de faits cités mot pour mot, vérifiée hors ligne par la gate `sources` ; seul agent à lire le web, il ne peut rien exécuter.
  Les autres agents lisent ces fiches ; s'il leur manque un fait, ils écrivent `SOURCE MANQUANTE : <question>` et le
  pilote lance la recherche puis les relance (fiche listée dans `.harness/a-relire.md` pour relecture) ;
- un contrôle de syntaxe après chaque fichier écrit par un agent (gates de niveau `edit`), rendu dans le résultat de l'outil ;
- un modèle par rôle d'agent (`models`), refusé s'il ne tourne pas sur cette machine (`models.localOnly`) ;
- le contrôle des livrables, les vérifications du plan filtrées et corrigées ;
- un oracle qui contrôle les tests avant de les verrouiller et arbitre les conflits test/code ;
- le verrouillage des tests déjà committés ;
- la fusion des tâches interbloquées, l'auto-réparation, un pré-vol ;
- une recette en boîte noire, avec preuve d'écart et « RAS » à prouver par des sondes ;
- les règles de la stack : paquets autorisés, commandes interdites, chemins protégés ;
- l'anti-paralysie des agents `harness-*`.

L'usage interactif d'opencode n'est pas bridé : les règles de pilotage ne s'appliquent qu'aux agents `harness-*`.

## Démarrer un projet

```bash
cd mon-projet
oc-harness init                 # détecte la stack (php-symfony, node, python, generic) ou --preset X
oc-harness research "barème IR 2026 : tranches, décote"   # si le besoin dépend de règles publiques :
                                # fiche docs/sources/<sujet>.md, faits cités et vérifiés (relis-la, committe-la)
oc-harness spec                 # entretien avec l'agent harness-spec : écrit docs/SPEC.md au format attendu
                                # (exigences REQ-1…, exemples de référence) ; ou : oc-harness spec --from notes.md
$EDITOR docs/SPEC.md            # relis : le besoin + des EXEMPLES DE RÉFÉRENCE (ils deviennent l'oracle des tests)
$EDITOR AGENTS.md .harness/harness.json   # stack, conventions, paquets autorisés, sonde
git add -A && git commit -m "besoin"
oc-doctor --smoke               # outils, gates exigées par le profil, modèles (locaux, connus, joignables, appel d'outil)
oc-harness plan                 # planner rédige PLAN.md, critic le relit, planner révise
oc-harness recette              # construit tout le plan, puis recette(s) + tâches correctives
oc-harness status               # avancement ; aussi : oc-harness card T05, oc-harness config
```

Le [guide](docs/GUIDE.md) détaille :
- l'ordre de lancement des agents et pourquoi ça marche avec un petit modèle ;
- comment la mémoire est construite, cherchée et sélectionnée ;
- comment la taille d'une tâche est bornée ;
- les économies mesurées.

## Configuration `.harness/harness.json`

Les sources sont fusionnées dans cet ordre :
1. valeurs par défaut sûres ;
2. le preset ;
3. `~/.config/opencode/harness/config.json` (réglages de la machine) ;
4. le projet.

Les tableaux s'ajoutent ; `["__replace", …]` remplace. Clés principales :

| Clé | Rôle | Exemple |
|---|---|---|
| `preset` | stack de base | `"php-symfony"`, `"node"`, `"python"`, `"generic"` |
| `verify.full` / `verify.quick` | porte de qualité (défaut : `oc-verify`, qui lance les gates) | `"bin/verify"` |
| `gates` | gates nommées `{cmd, report, file, level, scope, match, if, min, fallback, off}` ; voir [ARCHITECTURE.md](docs/ARCHITECTURE.md) | `{"test":{"cmd":"npx vitest run --reporter=junit --outputFile=.harness/out/junit.xml","report":"junit","file":".harness/out/junit.xml"}}` |
| `profile` | types de gates attendus par `oc-doctor` : `minimal`, `standard`, `strict` | `"strict"` |
| `diff`, `spec` | réglages de la gate intégrée `diff` (`maxLines`, `grading`, `forbid`, `strictScope`) et des gates du besoin (`sections`, `vague`, `unresolved`, `idPattern`) | `{"maxLines":400}` |
| `research` | recherche web : `trusted` (familles de domaines officielles, ex. `gouv.fr`), `requireOfficial`, `dir`, `search`, `maxSectionTokens`, `passes`, `auto` (recherche sur `SOURCE MANQUANTE`), `autoMax` | `{"trusted":["bofip.impots.gouv.fr"]}` |
| `models` | modèle par rôle (`default`, `research`, `spec`, `build`, `planner`, `critic`, `oracle`, `recette`) et `localOnly` (défaut `true`) | `{"default":"llamacpp/qwen3-coder","critic":"llamacpp/gemma4"}` |
| `checks` | ancien format, toujours lu : `{name, cmd, quick, if, okIfEmpty}` | `{"name":"tests","cmd":"npm test","if":"package.json"}` |
| `hygiene` | fichiers parasites et code mort (php, py, js, ts) | `{"deadCode":{"sourceDirs":["src"]}}` |
| `paths` | `deliverableRoot`, `tests` (préfixes), `testFile` (regex), `containerRoots` | `{"containerRoots":[["/app/","app/"]]}` |
| `verifAllow` | regex des vérifications permises dans le plan | `"^npm test$"` |
| `commandList` | corrige les commandes inexistantes (`prefix`, `list`) | `{"prefix":"bin/console ","list":"bin/console list --raw"}` |
| `packages` | listes blanches par gestionnaire (sinon audit seulement) | `{"npm":["^@types/"],"pip":["^pytest$"]}` |
| `shellDeny`, `protect`, `secretRead` | règles en plus de la base | `{"re":"^docker\\b","why":"…"}` |
| `network.allowHosts` | hôtes joignables (défaut : localhost) | `["localhost"]` |
| `setup`, `preflight` | lancés avant un run ; un pré-vol en échec arrête tout | `{"name":"php","cmd":"php -m \| grep -q intl"}` |
| `docs` | `spec`, `knowledge` (base de connaissance), `examples` (oracle) | |
| `probe` | sonde de la recette : `cmd`, `usage`, `allow` (commandes CLI permises) | `oc-probe run -- node src/cli.js 100 20` |
| `recette.scenarios` | scénarios obligatoires de la recette | |
| `plan` | `minTasks`, `maxFiles`, `firstTask` (regex) | |
| `context` | `keepResults`, `batch`, `keepReasoning`, `warnRatio`, `contextTokens` | |
| `modelUrl` | pré-vol du serveur du modèle ; par défaut déduit du fournisseur du modèle d'opencode (`baseURL` + `/models`) | `"http://127.0.0.1:8080/v1/models"` |
| `appUrl` | application en marche, pour `oc-live` (ou `HARNESS_APP_URL`) | `"http://127.0.0.1:8000"` |

## Outils

| Outil | Rôle |
|---|---|
| `oc-help` | liste toutes les commandes du kit ; `oc-help <commande>` affiche son mode d'emploi |
| `oc-fetch` | lecture web structurée de l'agent documentaliste : `search`, plan d'une page, `--section`, `--find` ; jamais d'adresse locale ou privée |
| `oc-harness` | pilote : `init`, `research`, `trust`, `spec`, `plan`, `run`, `recette`, `status`, `card`, `config`, `models`, `help` ; `--model fournisseur/modèle` |
| `oc-verify` | porte de qualité : les gates jusqu'au niveau `full` (`quick`, `ci` pour les autres) ; n'affiche que les échecs |
| `oc-gate` | `list` des gates, lancer certaines (`oc-gate test types`), un niveau (`--level edit --files a.php`), `--record` la référence des tests |
| `oc-doctor` | diagnostic : outils, gates exigées par le profil, modèles par rôle, versions ; `--smoke` fait appeler un outil à chaque modèle |
| `oc-memo` | mémoire validée : `add fait/lecon`, `search`, `list`, `inject` ; `--global` pour la machine |
| `oc-calc` | calculatrice sûre de l'oracle (aucune exécution de code arbitraire) |
| `oc-probe` | sonde HTTP (localhost) ou CLI (`run -- …`, commandes autorisées), avec `--grep`, `--absent`, `--status` |
| `oc-live` | sonde des composants Symfony UX Live (preset php-symfony) |

## Limites connues

- Les messages, les consignes des agents et la documentation sont **en français**. Le modèle peut quand même
  coder dans n'importe quelle langue.
- Les plugins utilisent l'API de plugins d'opencode v2, peu documentée. Une mise à jour majeure d'opencode
  peut demander une adaptation ; `bun test tests/` le détecte pour les garde-fous.
- Si un plugin `context-sentinel.ts` est présent, il est déplacé dans `plugins-disabled/` (même rôle que
  `harness-context`) ; la désinstallation le restaure.

## Documentation

- [`docs/GUIDE.md`](docs/GUIDE.md) : utilisation, agents et ordre, garde-fous, mémoire, taille des tâches, économies.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) : gates génériques (contrat, niveaux, gates intégrées anti-triche, profils, presets) et modèles par rôle.
- [`docs/ETUDE-DE-CAS.md`](docs/ETUDE-DE-CAS.md) : le projet d'origine, les choix détaillés et les 17 incidents
  qui ont fait naître chaque mécanisme.
- [`docs/diagrams/`](docs/diagrams/) : schémas interactifs (HTML autonome).

## Licence

[MIT](LICENSE)

