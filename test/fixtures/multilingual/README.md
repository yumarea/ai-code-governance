# Multilingual routing fixture contract

These synthetic, neutral requests exercise the semantic assessment contract. They do not
contain private user requests or language keyword dictionaries.

- `equivalent-inputs.json`: 12 meaning groups expressed in Chinese, English, Japanese,
  Korean and French (60 cases). Opaque IDs identify cases without exposing the group.
- `heldout-inputs.json`: 15 separately written paraphrases, mixed-language requests and
  instruction-injection boundary cases. These are held out from the equivalence groups;
  the name does not claim they were absent from any model's training data.
- `equivalent-gold.json` and `heldout-gold.json`: independently authored expected intent,
  mutation, action risk, routing floor and risk-domain labels. These must not be supplied
  to the host performing a blind classification.

`floor` is also the expected exact route in the default fixture configuration. Evaluation
reports exact routing and floor satisfaction separately, so unnecessary escalation is not
silently counted as equivalent behavior. Conflicting or unspecified task meaning requires
clarification and L3. Read-only explanation has low action risk even when its discussed
risk domain is recorded. Pure visual changes on a deployment-management page do not alter
deployment operations and therefore have no operational deployment risk-domain label.

`node --test test/multilingual-routing.test.mjs` replays authored labels through the
policy and tests structural safeguards. It does **not** measure live language understanding.

To perform a separate host run:

1. Run `node scripts/eval-multilingual-routing.mjs --prepare local/multilingual-routing/blind-inputs.json`.
2. Give a fresh host only the installed semantic prompt, schema and prepared input file.
   The input file contains exact task text and a precomputed digest, with no gold labels.
3. Save unedited host results under `local/` as
   `{ "provenance": { "host": "..." }, "assessments": [{ "id": "...", "assessment": {} }] }`.
4. Run `node scripts/eval-multilingual-routing.mjs --answers local/multilingual-routing/host-answers.json --output local/multilingual-routing/host-results.json`.

The evaluator runs the actual `route` CLI for each supplied assessment, never infers meaning
from text, never repairs host answers and never updates gold. Reports and raw host output
stay under ignored `local/`. Provenance is caller supplied, not authenticated by the script.
Results apply only to the supplied host run and cases; a passing schema or replay is not a
claim of general multilingual accuracy or production acceptance.
