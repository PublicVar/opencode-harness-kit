# Format obligatoire de PLAN.proposition.md (vérifié par le pilote oc-harness)

```
# Plan — <titre court>

- [ ] T01 <titre à l'impératif>
  <1 à 4 lignes : ce qu'il faut faire, précisément (noms de classes, fonctions, règles)>
  fichiers: chemin/A.ext, chemin/B.ext
  docs: docs/SPEC.md (section …)
  verif: <commande de vérification autorisée>
- [ ] T02 …
```

Règles vérifiées automatiquement (sinon le plan est refusé) :
- Numérotation T01, T02, … sans trou ; cases vides `- [ ]` ; nombre minimal de tâches (config).
- Chaque tâche a une ligne `fichiers:` (4 fichiers au plus) et au moins une ligne `verif:`.
- `verif:` n'accepte que les commandes de la liste blanche du projet (`oc-harness config` → `verifAllow`,
  plus la vérification du projet `verify.full` / `verify.quick`). Le pilote lance aussi la vérification
  complète du projet après chaque tâche.

Méthode de découpage (pour un petit modèle, une tâche = une session courte et neuve) :
- Une tâche = une idée, 1 à 3 fichiers, vérifiable par une commande.
- Ordre : installation et dépendances, puis cœur métier pur (testable sans framework), puis interface.
- Tests d'abord pour le métier : une tâche écrit le test (les exemples de référence de la documentation
  en font partie), la tâche suivante écrit le code qui le fait passer. Un test committé est VERROUILLÉ :
  le code devra s'y conformer. Un test écrit avant son code échoue : sa tâche a donc pour `verif:` la
  vérification rapide (la commande de `verify.quick`, par défaut `oc-verify quick`), et la tâche
  d'implémentation a pour `verif:` ce test.
- Si le besoin numérote ses exigences (REQ-1…), cite dans la tâche les identifiants qu'elle couvre : le test
  qui prouve une exigence doit citer son identifiant.
- Nommer explicitement classes, fonctions et chemins : la tâche suivante ne voit pas la conversation de la
  précédente, seulement le code et le plan. Respecter les conventions de nommage du framework.
- Dernières tâches : interface, tests fonctionnels, finitions (accessibilité, messages, mentions).
