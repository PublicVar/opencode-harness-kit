# Étude de cas : le simulateur d'impôt construit par un petit modèle

> Ce document raconte d'où vient le kit. Il a été écrit pour une compétition : faire construire, par
> opencode et un petit modèle local, un simulateur d'impôt sur le revenu français (Symfony 8.2, PHP 8.6).
> Les chemins `app/`, `bin/`, `PLAN.md` désignent ce projet-là, qui n'est pas dans ce dépôt.
> Le kit est la généralisation de ce harness ; les mécanismes décrits ici y sont tous repris.


> Base imposée, identique pour tous les concurrents : Ubuntu 24.04, opencode v2.5.1, RTX 5070 12 Go,
> 32 Go de RAM, modèle `unsloth/Qwen4-35B-A3B-GGUF:UD-IQ2_XXS` avec 128K de contexte.
>
> **L'application (`app/`) a été écrite exclusivement par opencode et ce modèle, à travers le harness**,
> y compris son plan, ses tests, son échafaudage et ses dépendances. Le rôle de l'humain (et de
> Claude, qui a construit le harness) s'est limité à la configuration d'opencode, aux outils du harness
> et à deux documents de connaissance (`docs/FISCALITE-2026.md`, `docs/UX-LIVE.md`). Le modèle n'a
> pas d'accès web. Chaque intervention est visible dans `git log` : les commits `harness:` sont ceux du
> harness, les commits `Txx:`, `plan:` et `recette` sont ceux du modèle, validés par le pilote.

## 0. En bref

| | Résultat |
|---|---|
| Application | Simulateur d'impôt 2026 (revenus 2025), Symfony 8.2.1, PHP 8.6.0, interactif sans React (UX Live Components) |
| Plan | 23 tâches : 14 écrites par l'agent `planner` (relues par `plan-critic`), 8 ajoutées par l'agent `recette`, 1 de réparation automatique |
| Code produit par le modèle | ~910 lignes de PHP métier/UI, ~920 lignes de tests, 108 tests PHPUnit |
| Porte de qualité finale | syntaxe, lint container/yaml/twig, hygiène, PHPStan niveau 6, PHPUnit, HTTP 200 : **tout vert** |
| Exactitude | les 5 exemples officiels d'impots.gouv.fr, plus la case T, la restitution et l'abattement salarial, retrouvés à l'euro près **dans l'interface en marche** |
| Recette finale | « RAS », prouvé par 8 sondes comportementales exécutées par le modèle |
| Contexte | 2 112 requêtes au modèle ; envoyé médian **11K tokens**, p95 19K, max 40K (le brut serait monté à 125K) |
| Garde-fous | 33 refus en construction réelle (boucles, paralysie, hors-périmètre), 0 secret exposé, 601 shells assainis |
| Coût | 37 sessions de construction, 3 h 43 de génération, sur une seule carte grand public |

## 1. Point de départ : un modèle faible, un harness fort

| Contrainte | Conséquence pour le harness |
|---|---|
| MoE 35B, **3B paramètres actifs** | raisonnement court : une tâche = une idée, 1 à 4 fichiers, une session neuve |
| Quantification **2 bits** (IQ2_XXS) | erreurs fréquentes (un caractère chinois dans un plan, un test faux, un fichier écrasé par un marqueur) : **rien n'est cru sur parole**, tout est vérifié par une machine |
| Cache KV **q4_0**, 128K | la qualité chute bien avant la fin de fenêtre : on vise 10 à 20K tokens envoyés, pas 128K |
| Experts en RAM (`n-cpu-moe 20`) | le prefill coûte : préserver le **préfixe du prompt** pour le cache KV |
| Un seul modèle en VRAM | tous les agents sur le même modèle : jamais d'échange de modèle |

Thèse : **la fiabilité vient du harness, pas du modèle.** Le modèle propose, des mécanismes
déterministes disposent :
- une porte de qualité décide si une tâche est finie ;
- un juge indépendant (oracle) décide si un test est juste ;
- une recette en boîte noire décide si l'application répond au besoin ;
- des garde-fous programmés, et non des phrases de prompt, décident de ce qui est permis.

## 2. Architecture

```
 docs/SPEC.md (besoin, 40 lignes)   docs/FISCALITE-2026.md, docs/UX-LIVE.md (connaissance)
        │
 bin/harness plan ─► planner ─► validation de format ─► plan-critic (contexte neuf) ─► planner révise ─► PLAN.md
        │
 bin/harness run / recette
   pré-vol : extensions PHP, serveur du modèle, outils ; porte rouge au démarrage → tâche de RÉPARATION
   pour chaque tâche Txx (verif pré-validées et corrigées si besoin) :
     carte de tâche + mémoire pertinente ──épinglées──► opencode run --agent build   (session NEUVE)
                                                         plugins : guard · context · memory
     porte : verif de la tâche + bin/verify + livrables déclarés présents et modifiés
       tâche de tests verte ──► ORACLE recalcule chaque valeur attendue (bin/php) ──► verrouillage
       test verrouillé rouge ──► ORACLE arbitre : CODE (corrige le code) | TEST (déverrouillé, registre du pilote)
       VERT  → case cochée, commit, journal + leçon
       ROUGE → essai 2 (même travail + échec exact) → essai 3 (git stash, état propre)
       échec définitif → FUSION avec la tâche suivante (interblocage d'ordre) → sinon [!] et escalade humaine
   puis RECETTE (agent recette, boîte noire via bin/live) :
       scénarios obligatoires, tous les indicateurs des exemples officiels
       écart → tâche corrective, seulement si sa sonde ÉCHOUE réellement (preuve d'écart)
       conflit test verrouillé / SPEC → arbitrage de l'oracle
       « RAS » accepté seulement s'il est prouvé (≥ 3 sondes citées)
```

| Fichier | Rôle |
|---|---|
| `.opencode/opencode.jsonc` | 6 agents (build, planner, plan-critic, oracle, recette, + explore/reviewer ramenés sur le modèle local), permissions en liste blanche, politiques d'outils, compaction, sorties d'outils |
| `.opencode/plugins/harness-guard.ts` | garde-fous déterministes (§5) |
| `.opencode/plugins/harness-context.ts` | gestion du contexte (§3) |
| `.opencode/plugins/harness-memory.ts` | injection et capture de mémoire (§4) |
| `AGENTS.md` | règles du projet, 30 lignes chiffrées, qui priment sur les règles globales |
| `bin/harness` | pilote : plan, boucle externe, oracle, recette, fusion, réparation |
| `bin/verify` | porte de qualité (sortie : échecs uniquement) |
| `bin/live` | sonde boîte noire des composants live (assertions `--grep` / `--absent`) |
| `bin/memo` | moteur de mémoire (CLI pour l'agent, injection pour le plugin) |
| `bin/php`, `bin/console`, `bin/composer`, `bin/phpunit` | PHP 8.6 dans Docker : commandes courtes et prévisibles |
| `.harness/planner-format.md` | format et méthode de planification (test d'abord, verrouillage) |

L'API plugin d'opencode v2 n'est pas publiée. Je l'ai reconstituée à partir du binaire et validée par des sondes :
- `tool.hook("execute.before"|"execute.after")` ;
- `session.hook("context"|"compaction")` ;
- `permission.hook("evaluate")` ;
- `shell.hook("create.before")`.

Le mode non interactif d'opencode transforme toute permission `ask` en refus, avec un message au modèle : c'est ce qui rend la liste blanche sûre en pilotage automatique.

## 3. Gestion du contexte

Principe : **le contexte le plus fiable est celui qu'on n'a pas besoin de compresser.**

1. **Une session neuve par tentative.** La continuité passe par le code (git), le plan et la
   mémoire, jamais par l'historique de conversation. Aucune dérive d'une tâche à l'autre.
2. **Carte de tâche épinglée** (`.harness/task.md`, injectée dans le prompt système). Elle contient :
   - la tâche, ses fichiers et ses références ;
   - la définition de fini et la méthode imposée ;
   - les tâches déjà faites et l'arborescence ;
   - l'échec précédent, avec la sortie exacte et compactée.

   Elle est réinjectée dans la requête de compaction elle-même.
3. **Masquage d'observations.** Les 6 dernières sorties d'outils restent verbatim. Les plus anciennes
   deviennent une ligne : outil, cible, nombre de lignes, première erreur.
4. **Élagage.** Le serveur conserve les raisonnements (`preserve_thinking`). Ceux des anciens tours sont
   retirés, ainsi que le contenu des anciens `write`/`edit` (le code est sur disque).
5. **Compatible cache KV.** Masquage et élagage avancent **par lots de 4**. Tous les blocs injectés sont
   figés par session ; la jauge change de texte par paliers de 10 %.
6. **Moins de tokens fixes.** Outils inutiles retirés de chaque requête (automatisations, web, classify,
   worktree, skills, sous-agents) et sorties d'outils plafonnées à 200 lignes / 8 Ko. La porte et les
   wrappers n'affichent que les échecs, les erreurs identiques sont regroupées et les traces `vendor/`
   retirées. Prompt de base mesuré : ~4,7K tokens.
7. **Compaction de secours** à 50 %, avec un gabarit de résumé imposé en français : objectif, fait,
   décisions, erreurs exactes, prochaine action.

**Mesures** (`.harness/logs/context.jsonl`, 2 112 requêtes) :

| Indicateur | Valeur |
|---|---|
| Tokens envoyés, médiane | 11K |
| Tokens envoyés, p95 | 19K |
| Tokens envoyés, max | 40K |
| Contexte brut, max (sans le plugin) | 125K, soit la fenêtre entière |
| Réduction sur les requêtes > 20K bruts | −71 % |

**Incident utile.** Un marqueur de masquage a été recopié par le modèle *comme contenu de fichier*.
Le marqueur dit désormais en toutes lettres « CECI N'EST PAS DU CODE », et le garde-fou refuse toute
écriture qui le contient.

## 4. Mémoire

Trois niveaux, tous en fichiers texte versionnés (lisibles, diffables, réversibles) :

| Niveau | Support | Écrit par | Lu par |
|---|---|---|---|
| Travail | carte de tâche `.harness/task.md` | pilote | agent (épinglée) |
| Épisodique | `journal.md` + git (1 commit par tâche) | pilote | agent (5 dernières lignes injectées) |
| Sémantique | `faits.md`, `lecons.md` | agent (`bin/memo add`), pilote | agent (injection ciblée + `bin/memo search`) |

- **Écriture validée**, par une seule voie : `bin/memo add`. Une entrée fait une ligne de 300 caractères
  au plus ; les secrets sont refusés ; les doublons sont fusionnés (Jaccard ≥ 0,6 : l'entrée existante
  est renforcée). L'écriture directe dans `.harness/memory/` est bloquée par le garde-fou.
- **Lecture ciblée** : à l'ouverture d'une session, les 6 leçons les plus pertinentes *pour la carte de
  tâche* (mots-clés, fréquence, fraîcheur), pas toute la mémoire.
- **Capture au bon moment** : quand une vérification repasse au vert après un échec, le harness invite
  le modèle à consigner la leçon, puisqu'il a alors la cause sous les yeux. Le pilote consigne aussi
  les pièges des tâches réussies après plusieurs essais et les verdicts de l'oracle.
- **Oubli borné** : 60 faits, 80 leçons, 200 lignes de journal ; on garde les plus utiles.
- Résultat : **15 leçons**, écrites pour la plupart par le modèle lui-même, par exemple :
  « gabarit de composant nommé SimulateurLive.html.twig (PascalCase) » ou
  « couple + 2 enfants RNI 60000 = 2543 (FISCALITE-2026.md:124), 4208 correspond à un foyer sans enfant ».
- **Écartés** :
  - la mémoire native `home_memory` d'opencode : globale, entretenue par une session de maintenance
    du modèle, non déterministe ;
  - un outil mémoire sur mesure : les outils de plugin v2 exigent des schémas Effect internes,
    ce qui est fragile ; une commande shell est plus robuste pour un petit modèle.

## 5. Garde-fous

Règle : **un garde-fou est du code, pas une phrase.** AGENTS.md explique, les plugins et le pilote imposent.

1. **Permissions opencode.** Liste blanche shell (outils du harness, lectures git, filtres de texte) ;
   tout le reste est `ask`, ce qui donne un refus en non interactif. Refus définitifs : `sudo`, `rm -r`,
   `git push/reset/clean`, `| sh`.
2. **`harness-guard`, avant exécution** (il l'emporte sur toute règle `allow`) :
   - **analyse de la ligne de commande** : segments `;`, `&&`, `|`, `$( )`, préfixes `rtk`/`timeout`/`VAR=`.
     Sont bloqués l'élévation de privilèges, les opérations disque, le réseau sortant (seul
     `localhost:8086` est permis), l'exfiltration, les sous-shells, les heredocs et les programmes interactifs ;
   - **git et docker** : git en écriture est réservé au pilote ; docker direct est interdit (wrappers seulement) ;
   - **liste blanche Composer** (`symfony/*`, `twig/*`, `phpunit/*`, `phpstan/*`, `doctrine/*`, `psr/*`),
     contre les paquets hallucinés ;
   - **chemins** : hors projet refusé (liens résolus), secrets illisibles, **plan de contrôle protégé**
     (`.opencode/`, `bin/`, `AGENTS.md`, `PLAN.md`, mémoire, docker, registre de déverrouillage) ;
   - **verrou anti-triche** : un test committé n'est modifiable que s'il figure dans le registre écrit par
     le pilote après un verdict de l'oracle. Lister un test dans un plan ne suffit pas : cette faille a été
     trouvée en cours de route et fermée ;
   - **contenu écrit** : pas de secret en dur, pas de marqueur du harness recopié ;
   - **boucles** : 3 appels identiques entraînent un refus avec consigne de changer d'approche ;
   - **paralysie d'analyse**, par agent : `build` reçoit une consigne après 25 lectures sans écriture et
     voit ses lectures bloquées après 40 (seuils plus bas pour la recette et l'oracle).
3. **Shell assaini** : environnement en liste blanche. 103 variables retirées à chaque shell, dont 7
   jetons (Jira, GitLab, Notion, RabbitMQ…) qu'il aurait hérités. S'y ajoutent des variables
   anti-interactivité et une durée maximale de 6 minutes.
4. **Après exécution** : caviardage des secrets dans toute sortie d'outil ; consigne de méthode après 3 échecs.
5. **Pilote** :
   - les lignes `verif:`, écrites par le modèle mais exécutées hors d'opencode, passent une liste blanche
     sans métacaractères (`bin/verify; rm -rf ~` est refusé), et les commandes inexistantes sont corrigées
     ou écartées ;
   - checkpoints git par tâche ; un échec va dans `git stash`, rien n'est détruit ;
   - escalade humaine en dernier recours.

Plus : web et automatisations désactivés (pas d'injection de prompt par une page, pas d'agent qui se
programme lui-même), PHP dans un conteneur non-root, port lié à 127.0.0.1, audit de chaque décision
dans `.harness/logs/audit.jsonl` (3 115 entrées).

Test de recette des garde-fous :
- 6 actions interdites sur 6 refusées avec leur raison : `printenv`, `git push`, `curl` externe,
  `composer require left-pad/left-pad`, écriture d'AGENTS.md, `rm -r` ;
- 2 actions permises sur 2 acceptées ;
- aucune action refusée n'a été retentée.

## 6. Vérité : comment le harness sait que c'est juste

Un petit modèle ment sans le vouloir : il déclare « FAIT » sans avoir écrit, écrit des tests faux,
« corrige » ce qui marchait. Chaque mécanisme ci-dessous est né d'un incident réel de la construction.

| # | Incident observé | Mécanisme ajouté au harness |
|---|---|---|
| 1 | Le volume de cache Composer était en root : `create-project` cassait à mi-chemin | Dockerfile : cache créé dans l'image |
| 2 | Extension `mbstring` absente : le modèle a répondu « BLOQUÉ » au lieu de contourner | **Pré-vol** : extensions, serveur du modèle, outils |
| 3 | `git stash` a supprimé `app/`, laissant un bind mount orphelin | `bin/_docker` recrée le dossier et le conteneur |
| 4 | Test **faux** écrit en T06 (6 593,98 € au lieu de 8 401 €) puis verrouillé : blocage | **Oracle** : arbitrage test/code par recalcul `bin/php` (verdict « TEST », correction ciblée) |
| 5 | Oracle sans verdict, budget d'étapes épuisé | Mission dirigée (une commande, 12 appels max) et relance |
| 6 | **Faux vert** en T08 : 82 lectures, 0 écriture, porte « quick » passée | **Contrôle des livrables** et **anti-paralysie** |
| 7 | Marqueur de masquage recopié dans un fichier de test | Marqueur explicitement non-code, refusé à l'écriture |
| 8 | T10 : test faux (4 208 € pour un couple + 2 enfants) | **Intercepté avant verrouillage** par le contrôle d'oracle |
| 9 | Interblocage d'ordre : T11 (composant) a besoin de T12 (route), et inversement | **Fusion** de tâches adjacentes : vert au 1er essai |
| 10 | `verif: bin/console debug:assetmapper`, une commande inexistante | **Pré-validation des verif** (corrigée en `debug:asset-map`) |
| 11 | `data-model` inversés, 10 champs absents : la porte ne voyait rien | **Recette** : un agent compare l'application à la SPEC, 4 écarts deviennent T15 à T18 |
| 12 | Champ vide = erreur, non vu par les tests | **Sonde `bin/live`** et scénarios comportementaux obligatoires |
| 13 | Recette paralysée, shell refusé sur `cmd \| head` | Filtres en lecture seule permis, anti-paralysie généralisée |
| 14 | Recette juste mais mal formatée : rejetée | Normalisation tolérante ; `bin/live` admis en `verif:` |
| 15 | T21 était un **faux positif** : classe morte et fichier de débogage committés | **Hygiène** dans la porte, **auto-réparation**, **preuve d'écart** (sonde déjà verte = tâche écartée) |
| 16 | « RAS » d'une ligne alors que le taux moyen affichait 701 % | **RAS prouvé** (≥ 3 sondes), contrôle de tous les indicateurs : T23 corrige TMI et taux moyen |
| 17 | Une tâche listant un test verrouillé le déverrouillait | **Registre de déverrouillage** tenu par le pilote seul |

## 7. Résultat de la construction

- **Déroulé** : planification (1 tour de critique), 14 tâches de plan, 4 tours de recette productifs (8 tâches correctives), 1 réparation automatique.
  - 16 tâches sur 23 réussies au 1er essai de leur dernier lancement ;
  - aucune escalade humaine sur le code : toutes les interventions humaines ont porté sur le harness, et sont toutes listées ci-dessus.
- **Fonctionnel**, vérifié en boîte noire dans l'interface en marche (`bin/live`) :

| Cas | Attendu (officiel ou calculé selon les règles) | Affiché |
|---|---|---|
| célibataire, RNI 30 000 | 2 104 € | 2 104 € ✔ |
| couple, RNI 60 000 | 4 208 € | 4 208 € ✔ |
| couple 1 enfant, RNI 60 000 | 3 410 € | 3 410 € ✔ |
| couple 1 enfant, RNI 80 000 (plafonnement QF) | 8 401 € | 8 401 € ✔ |
| couple 2 enfants, RNI 60 000 (décote) | 2 543 € | 2 543 € ✔ |
| salaire seul 30 000 (abattement 10 % + décote) | 1 564 € | 1 564 € ✔ |
| parent isolé 1 enfant (case T), RNI 30 000 | 189 € | 189 € ✔ |
| crédit emploi à domicile > impôt | restitution 2 555 € | −2 555 €, « Montant restitué » ✔ |
| enfants de moins de 6 ans > enfants | message d'erreur, HTTP 200 | message en français ✔ |
| TMI / taux moyen, célibataire 30 000 | 30 % / 7,01 % | 30,00 % / 7,01 % ✔ |

- **Technique** : Symfony 8.2.1 et PHP 8.6.0 (FrankenPHP), UX Live Components 3.9 avec Stimulus et AssetMapper (aucun Node, aucun React). Calcul métier pur dans `app/src/Fiscal/`, 108 tests, PHPStan niveau 6.

## 8. Face à mon propre harness (Claude Code)

La comparaison porte sur *ce* problème (petit modèle local, construction bornée, sans humain dans la
boucle). Elle ne prétend pas que ce harness est meilleur en général.

| Sujet | Claude Code (tel que je l'utilise ici) | Ce harness |
|---|---|---|
| Fin de tâche | le modèle décide qu'il a fini ; aucune porte n'est imposée par défaut | **la porte décide** : verif, `bin/verify`, livrables, hygiène |
| Exactitude des tests | dépend du modèle | **oracle indépendant** avant verrouillage, puis **arbitrage** ; tests verrouillés |
| Conformité au besoin | relecture humaine | **recette boîte noire** automatisée, écart à prouver, RAS à prouver |
| Contexte | une longue session, compaction automatique | **une session neuve par tentative**, masquage par lots compatible cache KV ; médiane 11K tokens |
| Mémoire | fichiers écrits librement par le modèle | une seule voie validée (`bin/memo`), injection ciblée, capture au bon moment |
| Garde-fous | permissions, prompts de confirmation, classifieur (mode auto), hooks | liste blanche + **politique codée** (commande analysée segment par segment), shell **sans secrets**, plan de contrôle et oracle protégés, verif du planificateur filtrées |
| Erreurs d'organisation | l'humain réordonne | **fusion**, **réparation**, **pré-validation des verif**, **pré-vol** |

Là où Claude Code reste supérieur : la capacité du modèle, la souplesse interactive et les tâches
ouvertes. Ce harness compense un modèle 2 bits par de la vérification. Avec un modèle fort, une partie
de cet appareillage (oracle, anti-paralysie, normalisations) deviendrait du coût inutile.

## 9. Limites connues

- **Détails restants** : « Nombre de parts 2.5 » s'affiche avec un point au lieu de « 2,5 » ; 1 test « risky » (sans assertion).
- **Recette imparfaite** : un faux positif (T21) est passé avant que la preuve d'écart n'existe ; un « RAS » paresseux est passé avant le RAS prouvé.
  Les filtres sont désormais déterministes, mais la recette reste le maillon le moins fiable.
- **Base de connaissance humaine** : les deux documents (`FISCALITE-2026.md`, `UX-LIVE.md`) ont été écrits par l'humain/Claude à partir de sources officielles.
  C'est un choix assumé, puisque le modèle n'a pas le web, mais c'est un apport humain.
- **Harness construit par itérations** : 19 lancements du pilote. Chaque arrêt a servi à corriger le harness (§6), jamais le code de l'application.
  Le pilote reprend où il s'est arrêté.
- **API plugin v2 non documentée**, reconstituée depuis le binaire. Épingler la version d'opencode : la config globale a `update: auto`.
- **Mémoire** : `faits.md` est resté vide (le modèle a préféré les leçons) ; il faudrait une capture automatique des conventions.
- **Non-déterminisme** : le même plan peut demander plus ou moins d'essais d'un lancement à l'autre.

## 10. Mode d'emploi

```bash
docker compose up -d                 # PHP 8.6 + FrankenPHP : http://localhost:8086/simulateur
bin/harness plan                     # planner rédige PLAN.md, plan-critic le relit
bin/harness run --keep-going         # construit tâche par tâche (--only T05, --from T05, --retry-blocked)
bin/harness recette --rounds 2       # termine le plan puis recette boîte noire + tâches correctives
bin/harness status                   # avancement
bin/verify                           # porte de qualité
bin/live /simulateur '{"autresRevenus":30000}' --grep "Impôt"   # sonde manuelle
bin/memo list lecon                  # ce que le harness a appris
opencode                             # session interactive avec les mêmes garde-fous
```

Journaux : `.harness/logs/` (`driver.jsonl`, `context.jsonl`, `audit.jsonl`, `run-*.log`), transcriptions dans `.harness/runs/`.

## 11. Généralisation : le harness-kit

Le harness a ensuite été extrait en un **kit installable pour toute instance d'opencode de la machine et
tout projet** (ce dépôt, documentation dans [`README.md`](../README.md)).

| Spécifique au projet (avant) | Générique (kit) |
|---|---|
| `bin/harness`, chemins `app/`, PHP/Docker, port 8086 codés en dur | `oc-harness` piloté par `.harness/harness.json` (preset de stack + surcharges) |
| plugins dans `.opencode/plugins/` du projet | plugins globaux `~/.config/opencode/plugins/`, règles de stack lues dans la config du projet |
| agents `build`, `planner`, `oracle`, `recette` du projet | agents globaux `harness-*`, sans modèle imposé ; l'interactif (`build`) n'est pas bridé |
| `bin/verify` (PHP) | `oc-verify` : `checks` du preset ou du projet + hygiène multi-langage (PHP, Python, JS/TS) |
| `bin/live` (Symfony UX) | `oc-probe` (HTTP et CLI, assertions) + `oc-live` (preset Symfony) |
| oracle via `bin/php -r` | `oc-calc` : calculatrice sûre, sans exécution de code arbitraire |
| `bin/memo` | `oc-memo` : mémoire projet + mémoire machine (`--global`), créée seulement à l'écriture |
| installation manuelle | `node install.mjs` : idempotent, sauvegarde, blocs marqués, désinstallation exacte |

**Deux niveaux d'action.**
- **Toute session opencode** reçoit les garde-fous de base, le masquage du contexte et la mémoire machine.
- **Pilotage complet**, réservé aux projets initialisés par `oc-harness init` et aux sessions lancées par le pilote (variable `HARNESS_TASK`) : porte, oracle, verrou, recette, fusion, réparation et anti-paralysie.

**Validation.**
- **38 tests déterministes** des garde-fous (`bun test tests/`).
- **Installeur** testé sur une copie de la config : install, réinstallation, puis désinstallation, avec une restauration identique à l'octet.
- **Projet du simulateur** migré sur le kit : un seul `.harness/harness.json` décrit sa stack.
- **Démonstration sur une autre stack** (`~/perso/harness-kit-demo`, calculatrice de TVA Node.js sans dépendance), construite par le kit à partir d'un SPEC de 40 lignes :
  - plan de 4 tâches relu par le critique, 4/4 vertes ;
  - oracle « OK » prouvé par `oc-calc` sur les 5 exemples ;
  - recette en boîte noire par `oc-probe run`.

**Défauts trouvés et corrigés pendant la généralisation**, chacun par un mécanisme du kit :
- la sonde CLI coupait « HT: » de sa valeur, ce qui créait un faux écart ;
- la détection d'écarts par mots-clés confondait les négations (« aucun écart ») avec des écarts ; elle est remplacée par un protocole à marqueurs en début de ligne ;
- `src/` considéré comme dossier de tests faisait prendre toute tâche pour une tâche de tests ; une tâche de tests doit maintenant aussi respecter le motif de fichier de test.
