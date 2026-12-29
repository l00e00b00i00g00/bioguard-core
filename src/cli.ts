import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import {
  createProductionScreeningIndex,
  createSandboxScreeningIndex,
  screeningCatalogManifestSchema,
} from './screening-catalog'
import {
  evaluateSequence,
  normalizeSequence,
  reasonForScreeningResult,
  roundScreeningScore,
  type SequenceFormat,
} from './screening-engine'

const maxInputBytes = 2_000_000

function printHelp() {
  process.stdout.write(`BioGuard Core local CLI\n\nUsage:\n  bioguard screen --input <file.fasta|-> [--mode sandbox|production] [--format fasta|raw] [--block]\n\nModes:\n  sandbox     Synthetic fixtures for local demonstration only.\n  production  Requires active, authorized public and validated catalogs; fails closed otherwise.\n\nExamples:\n  bioguard screen --input ./sample.fasta --mode sandbox\n  bioguard screen --input ./sample.fasta --mode production\n\nFrom the source repository:\n  npm run bioguard -- screen --input ./sample.fasta --mode sandbox\n`)
}

function parseOptions(args: string[]) {
  const options = new Map<string, string>()
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]
    if (!flag.startsWith('--')) throw new Error(`Option inattendue : ${flag}`)
    const value = args[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`Valeur manquante pour ${flag}`)
    if (options.has(flag)) throw new Error(`Option répétée : ${flag}`)
    options.set(flag, value)
    index += 1
  }
  return options
}

async function loadProductionIndex() {
  const candidates = [
    process.env.BIOGUARD_CATALOG_DIR,
    resolve(__dirname, 'data', 'screening'),
    resolve(process.cwd(), 'data', 'screening'),
  ].filter((candidate): candidate is string => Boolean(candidate))
  let directory: string | undefined

  for (const candidate of candidates) {
    try {
      await Promise.all([
        stat(resolve(candidate, 'public-catalog.json')),
        stat(resolve(candidate, 'validated-catalog.json')),
      ])
      directory = candidate
      break
    } catch {
      continue
    }
  }

  if (!directory) throw new Error('Les catalogues locaux BioGuard sont introuvables.')

  const [publicInput, validatedInput] = await Promise.all([
    readFile(resolve(directory, 'public-catalog.json'), 'utf8'),
    readFile(resolve(directory, 'validated-catalog.json'), 'utf8'),
  ])
  const publicManifest = screeningCatalogManifestSchema.parse(JSON.parse(publicInput) as unknown)
  const validatedManifest = screeningCatalogManifestSchema.parse(JSON.parse(validatedInput) as unknown)
  return createProductionScreeningIndex(publicManifest, validatedManifest)
}

async function run() {
  const cliArgs = process.argv.slice(2)
  if (cliArgs[0] === '--') cliArgs.shift()
  const [command, ...args] = cliArgs
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printHelp()
    return
  }
  if (command !== 'screen') throw new Error('Commande inconnue. Utilisez « help » pour afficher l’aide.')

  const blockRequested = args.includes('--block')
  const filteredArgs = args.filter((arg) => arg !== '--block')
  const options = parseOptions(filteredArgs)
  const inputPath = options.get('--input')
  const mode = options.get('--mode') ?? 'production'
  const format = (options.get('--format') ?? 'fasta') as SequenceFormat
  const acceptedOptions = new Set(['--input', '--mode', '--format', '--block'])

  if ([...options.keys()].some((key) => !acceptedOptions.has(key))) {
    throw new Error('Option inconnue. Utilisez « help » pour afficher l’aide.')
  }
  if (!inputPath) throw new Error('Le chemin --input est obligatoire.')
  if (mode !== 'production' && mode !== 'sandbox') throw new Error('--mode doit valoir sandbox ou production.')
  if (format !== 'fasta' && format !== 'raw') throw new Error('--format doit valoir fasta ou raw.')

  let contents: string
  if (inputPath === '-') {
    const chunks: Buffer[] = []
    let byteLength = 0
    for await (const chunk of process.stdin) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      byteLength += buffer.byteLength
      if (byteLength > maxInputBytes) throw new Error('L’entrée doit être inférieure ou égale à 2 Mo.')
      chunks.push(buffer)
    }
    contents = Buffer.concat(chunks).toString('utf8')
  } else {
    const absolutePath = resolve(process.cwd(), inputPath)
    const inputStats = await stat(absolutePath)
    if (!inputStats.isFile() || inputStats.size > maxInputBytes) {
      throw new Error('Le fichier doit être un fichier ordinaire inférieur ou égal à 2 Mo.')
    }
    contents = await readFile(absolutePath, 'utf8')
  }

  const sequence = normalizeSequence(contents, format)
  const index = mode === 'sandbox' ? createSandboxScreeningIndex() : await loadProductionIndex()
  const result = evaluateSequence(sequence.sequence, index, {
    reviewThreshold: index.profile.reviewThreshold,
    automaticBlock: blockRequested,
  })

  process.stdout.write(`${JSON.stringify({
    mode,
    status: result.decision,
    reason_code: result.reasonCode,
    reason: reasonForScreeningResult(result),
    score: roundScreeningScore(result.score),
    matched_source_kinds: result.matchedSourceKinds,
    sequence_length: sequence.length,
    engine_reference: index.engineReference,
    production_ready: mode === 'production',
  }, null, 2)}\n`)
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Erreur inconnue du CLI BioGuard.'
  process.stderr.write(`${JSON.stringify({ error: 'SCREENING_UNAVAILABLE', message })}\n`)
  process.exitCode = 2
})
