# bioguard-core

Standalone BioGuard Core local screening CLI and reference data.

BioGuard Core runs the deterministic k-mer screening engine locally, without
calling the hosted BioGuard AI API. It is intended for offline checks, CI
gates, and reference-only demonstrations. It does **not** emit validated
biosafety decisions and must not be used to authorize real orders without
operational, legal, and security review.

## Installation

The npm and Homebrew packages become available with the first release, v0.1.0.
Until then, run the tool [from the source repository](#from-the-source-repository).

### Run without installing

```bash
npx bioguard-core screen --input ./sample.fasta --mode sandbox
```

### Install globally

```bash
npm install -g bioguard-core
bioguard --help
```

### Install with Homebrew

```bash
brew tap l00e00b00i00g00/bioguard https://github.com/l00e00b00i00g00/bioguard-core
brew install l00e00b00i00g00/bioguard/bioguard-core
```

### Install in a project

```bash
npm install --save-dev bioguard-core
# or
pnpm add -D bioguard-core
```

Requirements:

- Node.js >= 20
- For `production` mode, local catalog files (`public-catalog.json` and
  `validated-catalog.json`)

## Usage

```text
bioguard screen --input <file.fasta|-> [--mode sandbox|production] [--format fasta|raw] [--block]
```

Options:

| Option | Required | Default | Description |
| --- | --- | --- | --- |
| `--input` | yes | — | Path to a FASTA/raw file, or `-` for stdin |
| `--mode` | no | `production` | `sandbox` (synthetic fixtures) or `production` (local catalogs) |
| `--format` | no | `fasta` | Input format: `fasta` or `raw` |
| `--block` | no | off | Allow restricted matches to produce `REJECTED` instead of review-only |

Modes:

- `sandbox`: uses synthetic fixtures for local demonstration only. No real
  reference data is used.
- `production`: loads `public-catalog.json` and `validated-catalog.json` from
  the package data directory or `BIOGUARD_CATALOG_DIR`. Production screening is
  fail-closed: if the validated catalog is empty or unauthorized, the command
  exits with code 2 and `SCREENING_UNAVAILABLE`.

## Examples

### Sandbox screening

```bash
bioguard screen --input ./sample.fasta --mode sandbox
```

Example output:

```json
{
  "mode": "sandbox",
  "status": "APPROVED",
  "reason_code": "NO_REFERENCE_MATCH",
  "reason": "Aucune correspondance selon les corpus locaux actifs.",
  "score": 0,
  "matched_source_kinds": [],
  "sequence_length": 40,
  "engine_reference": "bioguard-local-kmer/1.0.0|environment=sandbox|fixtures=synthetic-v1",
  "production_ready": false
}
```

### Production screening (fail-closed until authorized catalog)

```bash
bioguard screen --input ./sample.fasta --mode production
```

If no authorized validated catalog is present, the command prints:

```json
{"error":"SCREENING_UNAVAILABLE","message":"..."}
```

and exits with code 2.

### Read from stdin

```bash
cat ./sample.fasta | bioguard screen --input - --mode sandbox --format fasta
```

### Enable controlled block for restricted matches

```bash
bioguard screen --input ./sample.fasta --mode sandbox --block
```

### Use an alternate catalog directory

```bash
BIOGUARD_CATALOG_DIR=/path/to/catalogs bioguard screen --input ./sample.fasta --mode production
```

### From the source repository

```bash
npm run bioguard -- screen --input ./sample.fasta --mode sandbox
```

## Output

Successful screening prints a single JSON object:

| Field | Description |
| --- | --- |
| `mode` | `sandbox` or `production` |
| `status` | `APPROVED`, `REJECTED`, or `FLAGGED_FOR_REVIEW` |
| `reason_code` | Machine-readable reason (`NO_REFERENCE_MATCH`, `MATCH_REQUIRES_REVIEW`, etc.) |
| `reason` | Human-readable reason |
| `score` | Numeric score (0-100) |
| `matched_source_kinds` | Source kinds that matched (`validated`, `public`, `synthetic`) |
| `sequence_length` | Normalized sequence length |
| `engine_reference` | Engine and catalog reference string |
| `production_ready` | `true` only in production mode |

Errors are printed to stderr as JSON:

```json
{"error":"SCREENING_UNAVAILABLE","message":"..."}
```

## Package contents

- `dist/bioguard-core.cjs` — bundled CLI
- `dist/data/screening/` — local catalog manifests
- `LICENSE`, `dist/THIRD_PARTY_LICENSES/` — license files

## Development

```bash
npm ci
npm test
npm run build && npm run test:package
```

## License

Apache-2.0. See `LICENSE`.
