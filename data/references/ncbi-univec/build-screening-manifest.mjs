import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const sourceDirectory = dirname(fileURLToPath(import.meta.url))
const projectRoot = resolve(sourceDirectory, '../../..')
const fastaPath = resolve(sourceDirectory, 'UniVec_Core')
const manifestPath = resolve(projectRoot, 'data/screening/public-catalog.json')
const minimumReferenceLength = 12
const maximumRecords = 50_000
const maximumBases = 10_000_000
const fasta = await readFile(fastaPath)
const previousManifest = JSON.parse(await readFile(manifestPath, 'utf8'))

function parseFasta(contents) {
  const records = []
  let header = ''
  let sequenceLines = []

  function appendRecord() {
    if (!header) return

    const id = header.split(/\s+/, 1)[0]
    const sequence = sequenceLines.join('').replace(/\s+/g, '').toUpperCase().replaceAll('U', 'T')
    if (!id || !sequence || !/^[ACGTRYSWKMBDHVN]+$/.test(sequence)) {
      throw new Error(`Entrée FASTA invalide : ${id || '(sans identifiant)'}`)
    }
    records.push({ id, sequence })
  }

  for (const rawLine of contents.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    if (line.startsWith('>')) {
      appendRecord()
      header = line.slice(1).trim()
      sequenceLines = []
      if (!header) throw new Error('Le FASTA contient un en-tête vide.')
      continue
    }

    if (!header) throw new Error('Le FASTA doit commencer par un en-tête.')
    sequenceLines.push(line)
  }

  appendRecord()
  if (records.length === 0) throw new Error('Le FASTA ne contient aucune entrée.')
  return records
}

const importedRecords = parseFasta(fasta)
const seenIds = new Set()
let skippedShortRecords = 0
let totalBases = 0
const records = []

for (const record of importedRecords) {
  if (record.id.length > 160 || seenIds.has(record.id)) {
    throw new Error(`Identifiant UniVec invalide ou dupliqué : ${record.id}`)
  }
  seenIds.add(record.id)

  if (record.sequence.length < minimumReferenceLength) {
    skippedShortRecords += 1
    continue
  }

  totalBases += record.sequence.length
  if (totalBases > maximumBases) throw new Error('Le manifeste dépasse la limite de bases autorisée.')
  records.push({ ...record, disposition: 'review' })
}

if (records.length === 0 || records.length > maximumRecords) {
  throw new Error('Le nombre d’entrées dépasse les limites du manifeste.')
}

const recordsHash = createHash('sha256')
for (const record of records) {
  recordsHash.update(`${record.id.length}:${record.id}${record.disposition.length}:${record.disposition}${record.sequence.length}:${record.sequence}\n`)
}

const publishedAt = new Date()
const validUntil = new Date(publishedAt)
validUntil.setUTCDate(validUntil.getUTCDate() + 90)
const sourceHash = createHash('sha256').update(fasta).digest('hex')
const bibliographySources = (previousManifest.sources ?? [])
  .filter((source) => source.evidenceType === 'bibliography')
  .map((source) => ({
    ...source,
    note: 'Contexte bibliographique seulement; aucune séquence issue de cette publication n’est incluse dans ce manifeste.',
  }))

const manifest = {
  schemaVersion: 1,
  kind: 'public',
  status: 'active',
  name: 'Référence publique NCBI UniVec_Core — revue uniquement',
  version: `ncbi-univec-core-10.0-${publishedAt.toISOString().slice(0, 10).replaceAll('-', '.')}`,
  publishedAt: publishedAt.toISOString(),
  validUntil: validUntil.toISOString(),
  sourceUrl: 'https://ftp.ncbi.nlm.nih.gov/pub/UniVec/UniVec_Core',
  profile: {
    windowLength: minimumReferenceLength,
    reviewThreshold: 72,
    blockThreshold: 90,
    policyVersion: 'public-reference-only-v1',
    jurisdiction: 'non-regulatory',
  },
  sources: [
    {
      identifier: 'NCBI UniVec_Core build 10.0',
      title: 'UniVec_Core pour le repérage des vecteurs, linkers et adaptateurs',
      sourceUrl: 'https://ftp.ncbi.nlm.nih.gov/pub/UniVec/UniVec_Core',
      evidenceType: 'sequence-export',
      note: `Export NCBI UniVec_Core build 10.0; README.uv daté du 22 mai 2017. Les entrées de moins de ${minimumReferenceLength} bases sont omises. Toute correspondance est limitée à une revue humaine; ce corpus ne constitue pas un export IGSC ni une liste réglementaire de séquences de préoccupation. SHA-256 FASTA: ${sourceHash}. ${skippedShortRecords} entrée(s) trop courte(s) omise(s).`,
    },
    ...bibliographySources,
  ],
  recordsSha256: recordsHash.digest('hex'),
  records,
}

await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
console.info(JSON.stringify({
  manifest: manifestPath,
  status: manifest.status,
  importedRecords: records.length,
  totalBases,
  skippedShortRecords,
  recordsSha256: manifest.recordsSha256,
}, null, 2))
