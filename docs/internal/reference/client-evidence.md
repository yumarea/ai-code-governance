# Client evidence workflow

`aicg client verify` records a user's reported observations about one generated client projection. It validates the JSON structure and binds the observation to the exact client, surface, canonical path, projection path, template version, and current content hashes. It does not launch a client, execute `probe.command`, or authenticate the claimed result.

1. Run `aicg check . --json` and inspect `.ai-governance/manifest.json` for the intended projection.
2. Exercise that projection in the actual client yourself. Keep the observed output in your repository's evidence location.
3. Write a repository-relative JSON record. Replace these example paths and observations with those from your run:

   ```json
   {
     "schemaVersion": 1,
     "clientId": "github-copilot",
     "surface": "repository-instructions",
     "canonicalPath": "AGENTS.md",
     "projectionPath": ".github/copilot-instructions.md",
     "probe": { "command": "Describe the actual client action or command used" },
     "observations": [
       { "check": "entrypoint-load", "result": "pass", "detail": "Describe the observed result and retained output" }
     ]
   }
   ```

4. Preview and then record it:

   ```sh
   aicg client verify . --client github-copilot --projection .github/copilot-instructions.md --evidence evidence/copilot.json --dry-run --json
   aicg client verify . --client github-copilot --projection .github/copilot-instructions.md --evidence evidence/copilot.json --yes --json
   aicg check . --json
   ```

The command accepts only nonempty passing observations. Missing, malformed, mismatched, or failing observations are rejected before any receipt is written. Keep failing runs separately; the command does not convert them to success. Managed canonical drift or projection drift requires reviewing and synchronizing the generation before recording again.

The receipt store remains `.ai-governance/state/client-runtime-verifications.json` for compatibility. New receipts carry `evidenceKind: "self-reported"`. `selfReportedCoverage` reports `recorded`, `total`, per-projection identity, and `none`, `partial`, or `complete`. Two projections on the same surface retain separate receipts. Recording the same identity replaces its previous receipt. Changes to evidence bytes, canonical file bytes (including owner notes), projection bytes, or template version invalidate the recorded observation; receipts also expire after 90 days. Legacy receipts without exact identity and content bindings do not count toward this coverage.

**Complete self-reported coverage is not independent verification.** Both `runtimeVerified: false` and `realClientVerified: "unverified"` remain unchanged because there is no trusted client execution observer in this workflow. Structural `checked` remains a separate result.

Receipt updates use an exclusive `.lock` and strict atomic rename. A competing writer fails with a retry message; rerun it after the other writer finishes. A failed replacement retains the previous JSON and reports no success. If a process was interrupted, first confirm that no writer remains, then remove only its stale `.lock` file and retry. Symlink targets and ancestors are rejected for evidence, projections, canonical sources, and the receipt store. These path checks protect ordinary repository operations; they are not a sandbox against another process maliciously replacing directory entries during execution.
