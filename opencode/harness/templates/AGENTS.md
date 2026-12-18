# Règles du projet (priment sur les règles globales)

## Rôles
- Le pilote `oc-harness` choisit la tâche, la vérifie et committe. Toi, tu fais la tâche de la section « Mission en cours », puis tu rends ton rapport.
- `PLAN.md` est tenu par le pilote : ne le modifie pas, ne coche rien. Pas de sous-agent : travaille seul.

## Projet
- Besoin : `docs/SPEC.md`. Base de connaissance : voir `.harness/harness.json` (`docs.knowledge`).
- <stack, versions, conventions d'architecture et de style à compléter>

## Outils
- Vérifier : la commande indiquée dans « Définition de fini » de la carte de tâche (vérification rapide pendant l'écriture, complète avant le rapport). Une seule gate : `oc-gate <nom>` (ex. `oc-gate test`) ; la liste : `oc-gate list`.
- Après chaque écriture, le harness vérifie le fichier (syntaxe…) : une ligne « contrôle à l'édition … ROUGE » se corrige tout de suite.
- Mémoire : `oc-memo search "<mots>"` avant d'attaquer un problème connu ; `oc-memo add lecon "<symptôme> -> <correctif>"` après en avoir résolu un.
- Pas d'internet. Les règles et chiffres externes vérifiés (citations exactes, sources officielles) sont dans `docs/sources/`. S'il te manque un fait externe, ne le devine pas : écris une ligne seule « SOURCE MANQUANTE : <question précise> » et arrête-toi. Le pilote fait faire la recherche par l'agent `harness-research`, puis te relance avec la fiche.

## Budget de contexte
- `read` avec `offset`/`limit`, 200 lignes max. Chercher (`grep`, `glob`) avant de lire.
- Jamais lire les dépendances (`vendor/`, `node_modules/`, `.venv/`), les caches, `.git/`, les fichiers de verrouillage.
- Ne recopie jamais un fichier entier dans ta réponse.

## Interdits (le harness les bloque de toute façon)
- Modifier `.opencode/`, `AGENTS.md`, `PLAN.md`, `.harness/` (la mémoire passe par `oc-memo`).
- Sauter, désactiver ou affaiblir un test, ou masquer une erreur d'analyse (`@phpstan-ignore`, `eslint-disable`, `# type: ignore`…) : la gate `diff` le refuse. Corrige la cause.
- Modifier un test déjà committé : il est verrouillé. S'il échoue, corrige le code. S'il contredit la documentation, écris dans ton rapport « BLOQUÉ : test X contredit docs, valeur juste Y » : l'oracle arbitrera.
- Commandes git d'écriture, réseau sortant, `sudo`, `rm -r`, paquets hors liste blanche.
