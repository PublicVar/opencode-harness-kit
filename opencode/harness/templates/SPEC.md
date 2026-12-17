# Besoin

> Ce document dit QUOI construire, pas COMMENT : l'architecture, le découpage et le code sont produits par
> opencode et son modèle, via le harness.

<!-- Conventions lues par les gates (oc-gate spec-clarity, spec-coverage) :
     - chaque exigence porte un identifiant stable REQ-1, REQ-2… ; le test qui la prouve cite cet identifiant
       (commentaire ou nom du test) : « oc-verify ci » échoue si une exigence n'a aucun test ;
     - tout point que tu n'as pas tranché s'écrit [NEEDS CLARIFICATION: question] (ou [À PRÉCISER: …], TBD) :
       « oc-harness plan » refuse de planifier tant qu'il en reste.
     Ce commentaire n'est pas analysé. -->

## Demande
<ce que l'utilisateur veut, en 3 à 5 phrases>

## Contraintes techniques
<langage, framework, versions, ce qui est interdit, comment lancer l'application>

## Exigences
- REQ-1 <entrée / action / résultat attendu, vérifiable>
- REQ-2 <…>

## Exemples de référence (servent d'oracle aux tests)
| Exigence | Entrée | Résultat attendu |
|---|---|---|
| REQ-1 | | |

## Qualité attendue
- Cœur métier testé (dont les exemples de référence), tests fonctionnels, vérification du projet au vert.
