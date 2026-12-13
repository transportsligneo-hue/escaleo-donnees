# Escaleo – données de transport

Horaires de tous les réseaux de transport public de France (urbains, cars régionaux, trains), préparés chaque nuit à partir du Point d'accès national [transport.data.gouv.fr](https://transport.data.gouv.fr).

- `build/build.mjs` : le programme de préparation.
- Branche `data` : le résultat (`networks.json`, `n/<réseau>/net.json.gz`, `g/<carreau>.json`).

Chaque réseau garde la licence de son éditeur (Licence Ouverte ou ODbL) : voir `networks.json`. Les données dérivées sont publiées sous les mêmes licences.
