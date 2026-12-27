<div align="center">

# AI Code Governance

**Un seul ensemble de règles de projet pour vos agents de codage IA.**

<p>
  <a href="../../README.md">English</a> · <a href="../zh-CN/README.md">简体中文</a> · <a href="../ja/README.md">日本語</a> · <a href="../ko/README.md">한국어</a> · <strong>Français</strong>
</p>

Configurez des consignes communes pour Codex, Claude Code, Cursor, GitHub Copilot, Google Antigravity et DeepSeek Harness. AICG analyse votre dépôt, affiche les fichiers qui seront modifiés et demande une approbation et des vérifications pour les changements à fort impact.

[Démarrage rapide](#démarrage-rapide) · [Fonctionnalités](#fonctionnalités) · [Langues](#langues)

Node.js 22 ou ultérieur · [Apache-2.0](../../LICENSE)

</div>

## Démarrage rapide

```bash
npm install --global ai-code-governance
aicg config open
```

La commande npm installe uniquement AICG. Pour ajouter les quatre compétences par défaut à Codex, exécutez `aicg companions install --clients codex` avec Git installé.

La page de configuration s’ouvre en local sur `127.0.0.1`. Si l’installation l’a déjà ouverte, vous pouvez commencer directement dans cette page.

1. **Choisissez votre projet.** Sélectionnez son dossier, puis vérifiez les résultats de l’analyse. Confirmez les outils IA, le stade du projet et les technologies utilisées.
2. **Sélectionnez « Enregistrer et prévisualiser ».** AICG enregistre `aicg.config.json` et liste les fichiers de gouvernance que le plan créera ou mettra à jour.
3. **Sélectionnez « Appliquer au projet ».** Après votre confirmation, AICG génère les fichiers et les vérifie. Le code applicatif existant est conservé par défaut.
4. **Choisissez « Poursuivre avec un assistant IA ».** Copiez l’invite dans votre assistant de codage. Il complète la documentation de gouvernance en s’appuyant sur le code et les tests du projet, puis indique le résultat de `aicg check . --enforce`.

Pour une configuration guidée dans le terminal, exécutez `aicg` dans le dossier du projet après l’installation. Vous pourrez consulter le plan avant de l’appliquer. Pour lancer l’outil sans installation globale, utilisez `npx ai-code-governance`.

## Fonctionnalités

| Fonctionnalité | Dans votre projet |
| --- | --- |
| Règles communes | Les règles sont centralisées dans `docs/ai/`. AICG génère pour chaque agent les fichiers nécessaires pour y accéder. |
| Procédure adaptée à l’impact | Les recherches et les petites corrections suivent une procédure courte. Les changements qui touchent au comportement du produit ou à son architecture font l’objet d’une approbation et de vérifications adaptées à leur impact. |
| Équipes pour les tâches complexes | Lorsque le client prend en charge les sous-agents, le travail peut être réparti et relu par un sous-agent qui n’a pas participé à la mise en œuvre. |
| Mises à jour maîtrisées | Par défaut, `aicg sync .` conserve les fichiers. La suppression de fichiers gérés devenus inutiles fait l’objet d’un aperçu et d’une approbation distincts. |

`aicg check` contrôle la structure des fichiers et des consignes générés. La vérification du comportement réel d’un client demande des preuves d’exécution distinctes.

## Langues

La page de configuration propose cinq langues, dont le français. La langue des documents de gouvernance générés se règle séparément. Elle peut être l’anglais (`en`, par défaut) ou le chinois simplifié (`zh-CN`).

Pour les niveaux de tâches, les réglages par client et les commandes de mise à jour, consultez la documentation complète en [anglais](../../README.md) ou en [chinois simplifié](../zh-CN/README.md).
