# Guide du harness-kit : utilisation, fonctionnement, raisons des choix

Ce guide explique comment s'utilise le harness, ce qu'il lance et dans quel ordre, pourquoi il permet
à un petit modèle local de construire du logiciel juste, ce qu'il fait économiser, et comment
fonctionnent sa mémoire, ses garde-fous et son découpage des tâches.

Les schémas interactifs (zoom, recherche, thème) sont dans `docs/diagrams/*.html` ; les images ci-dessous en sont des captures.

---

## 1. L'idée en une phrase

**Le modèle propose, des mécanismes déterministes disposent.** Un modèle de 3 milliards de paramètres
actifs, quantifié en 2 bits, se trompe souvent et le dit rarement. Il n'est donc cru sur rien : un
script décide si une tâche est finie, un juge indépendant décide si un test est juste, une sonde décide si
le logiciel fait ce qui est demandé, et du code (pas des consignes) décide de ce qui est permis.

---

## 2. Dans un nouveau projet : qu'est-ce qui est lancé, par qui, dans quel ordre

![Déroulé d'un projet](diagrams/harness-run.png)

*Schéma interactif : [`diagrams/harness-run.html`](diagrams/harness-run.html)*

### Ce que fait l'humain (une fois)

```bash
cd mon-projet
oc-harness init                       # détecte la stack, crée .harness/, AGENTS.md, docs/SPEC.md, .opencode/
oc-harness research "sujet"           # si besoin : fiche de sources officielles citées (docs/sources/)
oc-harness spec                       # entretien : l'agent harness-spec écrit docs/SPEC.md au format attendu
$EDITOR docs/SPEC.md                  # relire : le besoin + des exemples de référence (entrée -> résultat attendu)
git add -A && git commit -m "besoin"
oc-harness plan                       # étape 1
oc-harness recette                    # étapes 2 et 3
```

`oc-harness init` crée :
- `.harness/harness.json` (stack, commandes de vérification, paquets autorisés, sonde) ;
- `.opencode/opencode.jsonc` (liste blanche shell de la stack, réglages de contexte) ;
- `AGENTS.md`, `docs/SPEC.md`, `.harness/planner-format.md` et les entrées du `.gitignore`.

### Étape 1 — Planifier (`oc-harness plan`)

| Ordre | Qui | Fait quoi | Contrôlé par |
|---|---|---|---|
| 1 | pilote | pré-vol : serveur du modèle joignable, outils présents, contrôles du projet | script |
| 2 | **harness-planner** | lit SPEC + documents, écrit `PLAN.proposition.md` | — |
| 3 | pilote | valide le format : numérotation, `fichiers:` (≤ 4), `verif:` en liste blanche, nombre minimal de tâches | script ; erreurs renvoyées au planificateur |
| 4 | **harness-critic** (session neuve) | cherche les manques : exigence non couverte, dépendance trop tardive, tâche trop grosse | — |
| 5 | harness-planner | réécrit le plan avec la critique | format revalidé |
| 6 | pilote | promeut en `PLAN.md`, committe | git |

### Étape 2 — Construire, tâche par tâche (`oc-harness run`, inclus dans `recette`)

Pour chaque tâche `- [ ] Txx` de `PLAN.md` :

1. **Carte de tâche** écrite par le pilote dans `.harness/task.md`. Elle contient :
   - la tâche, les fichiers et les références ;
   - la définition de fini et la méthode imposée ;
   - les tâches déjà faites et l'arborescence ;
   - l'échec précédent, le cas échéant.
2. **Session opencode neuve** avec l'agent **harness-build**. Les plugins y épinglent la carte et la mémoire pertinente dans le prompt système.
3. **Porte de qualité**, exécutée par le pilote et pas par le modèle :
   - la ou les `verif:` de la tâche ;
   - la vérification complète du projet ;
   - le contrôle des livrables : les fichiers déclarés existent et ont été modifiés.
4. Si la tâche n'écrit que des tests : **harness-oracle** (session neuve) recalcule chaque valeur attendue avec `oc-calc`. S'il trouve une erreur, la tâche est rouge avant que le test ne soit verrouillé.
5. Si un **test déjà verrouillé** échoue : l'oracle arbitre. « CODE » : le code doit changer. « TEST » : le pilote déverrouille ce seul test, dans son registre.
6. **Vert** : case cochée, commit, journal mémoire. Le test est désormais verrouillé.
7. **Rouge** :
   - essai 2 : le travail est gardé, la sortie d'échec exacte est ajoutée ;
   - essai 3 : retour à l'état propre (`git stash`) et récit de l'échec ;
   - puis **fusion** avec la tâche suivante, au cas où l'ordre du plan serait en cause ;
   - puis **escalade humaine** : la tâche est marquée `[!]`.

Au démarrage, si la porte est déjà rouge, le pilote crée une **tâche de réparation** et la confie au modèle avant toute autre.

### Étape 3 — Recetter (`oc-harness recette`)

1. **harness-recette** (session neuve) teste le logiciel **en marche** avec la sonde du projet. Elle a des scénarios imposés :
   - le cas minimal ;
   - chaque exemple de référence, tous indicateurs compris ;
   - une entrée invalide.
2. **Le pilote filtre** :
   - une tâche corrective dont la sonde *passe déjà* est un faux positif, écartée ;
   - un « RAS » sans au moins 3 sondes citées est refusé ;
   - un conflit entre un test verrouillé et le besoin part à l'oracle.
3. Les écarts prouvés deviennent de nouvelles tâches, construites comme à l'étape 2. On recommence, 2 tours par défaut.

### Les agents

| Agent | Rôle | Peut écrire | Shell | Étapes max |
|---|---|---|---|---|
| `harness-research` | cherche dans les sources web (`oc-harness research`) | `docs/sources/`, ses notes | `oc-fetch`, `oc-calc`, `oc-gate sources`, lecture | 60 |
| `harness-spec` | écrit le besoin avec l'humain (`oc-harness spec`) | `docs/` seulement | `oc-calc`, `oc-gate spec*`, lecture | 40 |
| `harness-build` | réalise une tâche | le code (sauf zones protégées) | liste blanche du projet | 80 |
| `harness-planner` | rédige le plan | `PLAN.proposition.md` seulement | aucun | 20 |
| `harness-critic` | relit le plan | `PLAN.critique.md` seulement | aucun | 15 |
| `harness-oracle` | juge les tests | `.harness/verdict.md` seulement | `oc-calc`, lecture | 30 |
| `harness-recette` | teste le logiciel en marche | `.harness/recette.md` seulement | sondes, lecture | 60 |

Chaque agent juge ou relecteur travaille dans un **contexte neuf** : il ne voit pas le raisonnement de
celui qu'il contrôle, donc il ne partage pas ses erreurs. L'usage interactif d'opencode (agent `build`
habituel) n'est pas bridé : seules les sessions lancées par le pilote ont la carte et les règles de pilotage.

---

## 3. Pourquoi ça marche avec un petit modèle

| Faiblesse d'un modèle 2 bits, 3B actifs | Réponse du harness |
|---|---|
| Raisonnement court, se perd dans les longues tâches | une tâche = une idée, ≤ 4 fichiers, une commande de vérification ; session neuve à chaque essai |
| Qualité qui chute quand le contexte s'allonge | masquage des vieilles sorties ; envoyé médian 11K tokens, jamais plus de 64K |
| Déclare « FAIT » sans avoir fait | la porte et le contrôle des livrables décident, pas le rapport du modèle |
| Écrit des tests faux puis « corrige » le code pour les suivre | oracle indépendant avant verrouillage, puis arbitrage |
| Affaiblit un test pour passer | test committé verrouillé ; seul le registre du pilote peut le déverrouiller |
| Relit sans fin sans écrire (paralysie) | consigne à 25 lectures, blocage des lectures à 40 |
| Répète la même action | 3 appels identiques entraînent un refus avec consigne de changer d'approche |
| Recopie ce qu'il voit, même un marqueur | marqueur explicitement « pas du code », toute écriture qui le contient est refusée |
| Ne connaît pas le domaine, n'a pas le web | base de connaissance locale (`docs/`), exemples de référence dans la SPEC |
| Se trompe d'ordre dans le plan | relecture par le critique, fusion automatique des tâches interbloquées |
| Laisse des déchets (fichiers de débogage, classes en double) | hygiène dans la porte, réparation automatique |

Le modèle n'a jamais à « savoir » s'il a réussi : il a juste à réagir à des messages d'erreur précis et
courts. C'est ce qu'un petit modèle fait le mieux.

---

## 4. Ce que ça fait économiser

Mesures sur la construction du simulateur d'impôt (77 sessions, 2 195 requêtes au modèle) :

| Mesure | Sans le harness (brut) | Avec | Gain |
|---|---|---|---|
| Tokens de prompt cumulés | 68,2 M | 24,6 M | **43,6 M évités (−64 %)** |
| Taille du prompt, médiane par requête | — | 11K | |
| Pic par session, médiane | 23,6K | 14,7K | −38 % |
| Pic maximal | 125K (la fenêtre entière) | 40K | −68 % |
| Sessions au-delà de 64K tokens | 13 sur 77 | **0** | |
| Sessions au-delà de 100K tokens | 3 | 0 | |

Les tokens de prompt ne sont pas tous recalculés grâce au cache KV de llama.cpp : le gain en temps de
calcul est inférieur au gain en tokens. C'est pourquoi le masquage avance **par lots de 4** : le préfixe
du prompt ne change qu'une requête sur 4, et le cache reste réutilisable le reste du temps. Le gain
principal est la **qualité** : un modèle 2 bits décroche bien avant 128K, et aucune session n'a dépassé 64K.

D'autres économies sont réalisées :
- **Outils retirés** de chaque requête du pilote : 9 outils sur 18 (automatisations, web, classify, worktree).
- **Sorties plafonnées** : 200 lignes / 8 Ko par outil. La porte n'affiche que les échecs (40 lignes au plus par contrôle), regroupe les erreurs identiques et retire les traces des dépendances.
- **Retours ciblés** : une tâche ratée repart avec l'erreur exacte, pas avec l'historique de conversation.
- **Temps humain** : 0 ligne de code applicatif écrite à la main. 17 défauts ont été rattrapés par des mécanismes et non par relecture humaine : 2 tests faux, 1 faux vert, du code mort, un fichier de débogage, des `data-model` cassés, des taux affichés à 701 %…
- **Coût machine** : la construction du simulateur a pris 37 sessions et 3 h 43 de génération sur une carte grand public, sans API payante.

---

## 5. À quoi servent les garde-fous

![Garde-fous](diagrams/guardrails.png)

*Schéma interactif : [`diagrams/guardrails.html`](diagrams/guardrails.html)*

Un agent autonome exécute des commandes sans humain pour cliquer « autoriser ». Les garde-fous existent
pour qu'une erreur du modèle reste **réversible et locale**, et pour que le modèle ne puisse pas
**tricher avec ses propres juges**.

| Couche | Protège contre | Exemple réel (journal d'audit) |
|---|---|---|
| 1. Permissions opencode | toute commande non prévue (en automatique, « demander » devient « refuser ») | commande hors liste blanche refusée avec message |
| 2. harness-guard (avant exécution) | destruction (`rm -r`, disque, git push/reset), privilèges, réseau sortant, exfiltration, sous-shells, programmes interactifs | `curl https://…` refusé, `docker ps` refusé |
| | paquets hallucinés (liste blanche par gestionnaire) | `composer require left-pad/left-pad` refusé |
| | modification de ses propres règles (`.opencode/`, `AGENTS.md`, `PLAN.md`, mémoire, registre) | écriture d'AGENTS.md refusée |
| | **triche** : modifier un test validé | test verrouillé refusé ; déverrouillage seulement via l'oracle |
| | boucles, paralysie, marqueur recopié | 4 paralysies, 3 boucles interrompues pendant la construction |
| 3. Shell assaini | fuite des secrets de l'utilisateur vers l'agent | 103 variables retirées par shell, dont 7 jetons d'API |
| 4. Sortie filtrée | secret affiché par une commande | caviardage `sk-…[CAVIARDÉ]` |
| 5. Pilote | `verif:` écrites par le modèle mais exécutées hors opencode | `bin/verify; rm -rf ~` refusé ; échec mis de côté par `git stash` (rien n'est détruit) |

Chaque refus **revient au modèle avec sa raison** (« GARDE-FOU : … refusé : … ; fais plutôt … ») :
le modèle se corrige au lieu de s'acharner. Toutes les décisions sont journalisées dans
`.harness/logs/audit.jsonl`. Les garde-fous sont couverts par **38 tests déterministes** (`bun test tests/`).

---

## 6. La mémoire

![Mémoire](diagrams/memory.png)

*Schéma interactif : [`diagrams/memory.html`](diagrams/memory.html)*

### Comment elle est construite

- **Trois fichiers texte par projet**, versionnés dans git (`.harness/memory/`) :
  - `faits.md` : conventions et décisions, 60 entrées au plus ;
  - `lecons.md` : la forme « symptôme → correctif », 80 au plus ;
  - `journal.md` : l'avancement, 200 lignes au plus.

  Il s'y ajoute une **mémoire machine** (`~/.config/opencode/harness/memory/`) pour les leçons valables dans tous les projets.
- **Une seule voie d'écriture** : `oc-memo add fait|lecon "…"`. Les règles :
  - une entrée = une ligne de 300 caractères au plus ;
  - refus de tout ce qui ressemble à un secret ;
  - **dédoublonnage** : si une entrée existante partage au moins 60 % de ses mots significatifs avec la nouvelle (Jaccard ≥ 0,6), elle est *renforcée* au lieu d'être dupliquée.

  L'écriture directe dans les fichiers est refusée par le garde-fou.
- **Trois sources d'écriture** :
  - **le modèle**, au bon moment : quand une vérification repasse au vert après un échec, le plugin ajoute à la sortie « consigne la leçon : oc-memo add lecon "<symptôme> -> <correctif>" ». C'est le moment où il a la cause sous les yeux ;
  - **le pilote**, automatiquement : journal de chaque tâche, piège des tâches réussies après plusieurs essais, verdicts de l'oracle ;
  - **l'humain**, s'il le souhaite.
- **Oubli borné** : au-delà des limites, on garde les entrées les plus utilisées puis les plus récentes.

### Comment on y cherche

`oc-memo search "mots clés"` découpe la requête en mots significatifs : minuscules, sans accents, sans
mots vides, 3 lettres au moins. Il note chaque entrée :

```
score = (nombre de mots communs avec la requête)
      + 0,2 × min(nombre d'usages, 5)
      − 0,01 × min(âge en jours, 60)
```

Une entrée sans aucun mot commun obtient 0 et n'est jamais retournée. Les 5 meilleures sont affichées,
et chacune voit son compteur d'usages augmenter. Ce qui sert remonte, ce qui ne sert pas finit par être oublié.

### Comment on choisit ce qu'on donne à la tâche

À la première requête de chaque session, le plugin `harness-memory` lance
`oc-memo inject .harness/task.md`. **La carte de tâche sert de requête** :

| Partie | Sélection |
|---|---|
| Faits du projet | les 25 derniers (ils sont courts et valent pour tout le projet) |
| Leçons du projet | les **6 meilleures pour cette carte** (même score que la recherche) |
| Journal | les 5 dernières lignes (où en est le projet) |
| Leçons de la machine | les 3 meilleures pour cette carte |

Le bloc fait au plus 4 000 caractères et il est **figé pour la session**. Il reste donc identique
d'une requête à l'autre, ce qui laisse le cache KV intact.

Exemple réel : pour une tâche sur le composant live, la leçon « gabarit de composant nommé
SimulateurLive.html.twig (PascalCase) » remonte, car elle partage les mots *composant*, *gabarit*,
*SimulateurLive* avec la carte. Les leçons sur PHPStan, sans mot commun, ne sont pas injectées.

**Pourquoi pas une base vectorielle ?** Des fichiers texte avec un score par mots-clés sont :
- **déterministes** : même carte, même mémoire injectée ;
- **lisibles et corrigeables** par un humain (`git diff`) ;
- sans dépendance, hors ligne, sans modèle d'embeddings à charger à côté du LLM dans 12 Go de VRAM ;
- **suffisants** à l'échelle d'un projet (quelques dizaines d'entrées).

---

## 7. Comment le plan sait qu'une tâche n'est pas trop grosse

Le harness **ne mesure pas** la complexité d'une tâche ; il la **borne** et **observe** le résultat.

1. **Règles de découpage**, données au planificateur (`.harness/planner-format.md`) :
   - une tâche = une idée, 1 à 3 fichiers ;
   - tests d'abord pour le métier : une tâche écrit le test, la suivante le code ;
   - noms de classes, fonctions et chemins explicites, car la tâche suivante ne voit que le code et le plan.
2. **Bornes vérifiées par le pilote** :
   - au plus 4 fichiers par tâche ;
   - au moins une commande de vérification exécutable (en liste blanche) ;
   - nombre minimal de tâches, ce qui empêche un plan « tout en une tâche ».

   Un plan qui viole ces règles est renvoyé au planificateur avec la liste des erreurs.
3. **Relecture** : le critique a pour consigne explicite de signaler les « tâches trop grosses » et les vérifications qui ne prouvent rien.
4. **Bornes à l'exécution**, qui servent de signal :
   - 80 étapes d'outils, 30 minutes, 3 essais ;
   - la paralysie (lectures sans écriture) est détectée.

   Une tâche trop grosse échoue, et la sortie exacte de l'échec guide l'essai suivant.

**Limite assumée.** Si une tâche est vraiment trop grosse, le harness ne la redécoupe pas tout seul : il
fusionne (ce qui la grossit) puis escalade vers l'humain. En pratique, sur 27 tâches (23 du simulateur et 4
de la démo Node), aucune n'a été bloquée pour cause de taille. Les échecs venaient de l'ordre, d'un test faux,
de l'environnement ou d'une paralysie de lecture, et ont été absorbés par la fusion, l'oracle, le pré-vol ou
l'anti-paralysie. Un « redécoupage
automatique » est la prochaine amélioration naturelle.

---

## 8. Pourquoi des scripts plutôt que des consignes ou des agents

| Raison | Explication |
|---|---|
| **Déterminisme** | un script donne la même réponse à chaque fois ; un modèle 2 bits, non. Ce qui doit être sûr (fin de tâche, permissions, mémoire) est donc du code. |
| **Non négociable** | le modèle peut ignorer une phrase d'AGENTS.md ; il ne peut pas contourner une exception levée par un plugin. |
| **Zéro token** | la logique du pilote, de la porte et de la mémoire ne coûte rien au contexte du modèle ; seule la sortie utile (échecs, courte) y entre. |
| **Testable** | 38 tests automatiques couvrent les garde-fous ; une consigne de prompt ne se teste pas. |
| **Commandes courtes pour le modèle** | `oc-verify`, `oc-memo search x`, `oc-probe …` : une ligne, une sortie compacte. Un petit modèle utilise bien un outil simple ; il orchestre mal une procédure de dix étapes. |
| **Réversible** | le pilote committe chaque tâche validée et met les échecs de côté (`git stash`) : rien n'est perdu, tout s'annule. |
| **Même outil pour l'humain et le modèle** | `oc-verify`, `oc-probe`, `oc-memo` s'utilisent aussi à la main pour contrôler ce que dit le modèle. |

Le modèle garde ce qu'il fait mieux qu'un script : comprendre un besoin, écrire du code, lire une erreur
et la corriger, juger si un test correspond à un document.

---

## 9. Aide-mémoire

| Commande | Effet |
|---|---|
| `node install.mjs` / `--uninstall` | installe / retire le kit (sauvegarde automatique, restauration exacte) |
| `oc-help` / `oc-help oc-gate` | toutes les commandes du kit / mode d'emploi d'une commande |
| `oc-harness init [--preset node]` | prépare un projet |
| `oc-harness research "sujet" [--url U]` / `trust <domaine>` | fiche de sources vérifiée / valide un domaine comme officiel |
| `oc-harness spec [--from notes.md] [--auto]` | rédige le besoin au format attendu, avec l'agent harness-spec |
| `oc-harness plan` | planifie (planner, critic) |
| `oc-harness run [--only T05] [--keep-going]` | construit |
| `oc-harness recette [--rounds 2]` | construit puis recette |
| `oc-harness status` / `card T05` / `config` | avancement / carte d'une tâche / configuration fusionnée |
| `oc-verify [quick\|ci]` | porte de qualité (les gates) ; `oc-gate list` les détaille |
| `oc-doctor [--smoke]` | diagnostic : outils, gates, modèles par rôle |
| `oc-memo add lecon "…"`, `search "…"`, `list` | mémoire (`--global` pour la machine) |
| `oc-probe URL --grep … --absent …` / `oc-probe run -- cmd` | sonde boîte noire HTTP / CLI |
| `oc-calc 'a = 1; a * 2'` | calculatrice sûre |

Pour aller plus loin : [`docs/ETUDE-DE-CAS.md`](ETUDE-DE-CAS.md) (choix détaillés, 17 incidents, mesures) et
[`README.md`](../README.md) (installation et clés de configuration).
