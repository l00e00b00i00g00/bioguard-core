import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  createScreeningIndex,
  localScreeningEngineVersion,
  type ScreeningIndex,
  type ScreeningProfile,
  type ScreeningReferenceSource,
} from './screening-engine'

const maxCatalogRecords = 50_000
const maxCatalogBases = 10_000_000
const referenceAlphabet = /^[ACGTRYSWKMBDHVN]+$/

const screeningProfileSchema = z.object({
  windowLength: z.number().int().min(8).max(64),
  reviewThreshold: z.number().int().min(50).max(100),
  blockThreshold: z.number().int().min(50).max(100),
  policyVersion: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  jurisdiction: z.string().trim().min(2).max(80),
}).strict().superRefine((profile, context) => {
  if (profile.blockThreshold < profile.reviewThreshold) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Le seuil de blocage doit être supérieur ou égal au seuil de revue.',
      path: ['blockThreshold'],
    })
  }
})

const secureUrlSchema = z.string().url().refine((value) => {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
})

const catalogSourceSchema = z.object({
  identifier: z.string().trim().min(1).max(160),
  title: z.string().trim().min(1).max(240),
  sourceUrl: secureUrlSchema,
  evidenceType: z.enum(['bibliography', 'sequence-export']),
  note: z.string().trim().min(1).max(500),
}).strict()

const catalogRecordSchema = z.object({
  id: z.string().trim().min(1).max(160),
  sequence: z.string().min(1).max(maxCatalogBases),
  disposition: z.enum(['block', 'review']),
}).strict()

export const screeningCatalogManifestSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.enum(['public', 'validated']),
  status: z.enum(['active', 'pending']).default('active'),
  statusReason: z.string().trim().min(1).max(500).optional(),
  name: z.string().trim().min(1).max(120),
  version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  publishedAt: z.string().datetime({ offset: true }),
  validUntil: z.string().datetime({ offset: true }),
  sourceUrl: secureUrlSchema,
  profile: screeningProfileSchema.nullable(),
  sources: z.array(catalogSourceSchema).max(100).default([]),
  recordsSha256: z.string().regex(/^[a-f0-9]{64}$/),
  records: z.array(catalogRecordSchema).max(maxCatalogRecords),
}).strict().superRefine((manifest, context) => {
  if (manifest.status === 'pending') {
    if (manifest.profile !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Un manifeste en attente ne peut pas déclarer un profil de production.',
        path: ['profile'],
      })
    }
    if (manifest.records.length > 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Un manifeste en attente ne peut pas contenir de séquences actives.',
        path: ['records'],
      })
    }
    if (!manifest.statusReason) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Un manifeste en attente doit expliquer pourquoi sa source manque.',
        path: ['statusReason'],
      })
    }
    return
  }

  if (manifest.profile === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Un manifeste actif doit définir un profil de screening.',
      path: ['profile'],
    })
  }
  if (manifest.records.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Un manifeste actif doit contenir des séquences de référence.',
      path: ['records'],
    })
  }
  if (manifest.statusReason) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Un manifeste actif ne peut pas porter de motif d’attente.',
      path: ['statusReason'],
    })
  }
})

export type ScreeningCatalogManifest = z.infer<typeof screeningCatalogManifestSchema>

function normalizeReference(sequence: string) {
  const normalized = sequence.replace(/\s+/g, '').toUpperCase().replaceAll('U', 'T')
  if (!normalized || !referenceAlphabet.test(normalized)) {
    throw new Error('Le catalogue contient une séquence de référence invalide.')
  }
  return normalized
}

export function hashReferenceRecords(
  records: Array<{ id: string; sequence: string; disposition: 'block' | 'review' }>,
) {
  const hash = createHash('sha256')

  for (const record of records) {
    const sequence = normalizeReference(record.sequence)
    hash.update(`${record.id.length}:${record.id}${record.disposition.length}:${record.disposition}${sequence.length}:${sequence}\n`)
  }

  return hash.digest('hex')
}

function validateManifest(input: unknown, expectedKind: ScreeningCatalogManifest['kind']) {
  const parsed = screeningCatalogManifestSchema.safeParse(input)
  if (!parsed.success || parsed.data.kind !== expectedKind) {
    throw new Error(`Le manifeste ${expectedKind} est absent ou invalide.`)
  }

  const manifest = parsed.data
  const now = Date.now()
  const publishedAt = Date.parse(manifest.publishedAt)
  const validUntil = Date.parse(manifest.validUntil)

  if (publishedAt > now + 60_000 || validUntil <= now || validUntil <= publishedAt) {
    throw new Error(`Le manifeste ${expectedKind} est expiré ou sa période de validité est invalide.`)
  }

  if (manifest.status === 'pending') {
    if (hashReferenceRecords([]) !== manifest.recordsSha256) {
      throw new Error(`L'empreinte du manifeste ${expectedKind} en attente ne correspond pas.`)
    }
    return { ...manifest, records: [] }
  }

  if (manifest.profile === null) {
    throw new Error(`Le manifeste ${expectedKind} actif ne définit aucun profil de screening.`)
  }

  const profile = manifest.profile
  const recordIds = new Set<string>()
  let totalBases = 0
  const records = manifest.records.map((record) => {
    if (recordIds.has(record.id)) {
      throw new Error(`Le catalogue ${expectedKind} contient des identifiants dupliqués.`)
    }
    recordIds.add(record.id)

    const sequence = normalizeReference(record.sequence)
    if (sequence.length < profile.windowLength) {
      throw new Error(`Le catalogue ${expectedKind} contient une séquence trop courte.`)
    }

    totalBases += sequence.length
    if (totalBases > maxCatalogBases) {
      throw new Error(`Le catalogue ${expectedKind} dépasse sa limite de taille.`)
    }

    return { ...record, sequence }
  })

  if (hashReferenceRecords(records) !== manifest.recordsSha256) {
    throw new Error(`L'empreinte du catalogue ${expectedKind} ne correspond pas.`)
  }

  if (expectedKind === 'public' && records.some((record) => record.disposition === 'block')) {
    throw new Error('Les références publiques ne peuvent pas déclencher seules un blocage automatique.')
  }

  if (expectedKind === 'validated' && !records.some((record) => record.disposition === 'block')) {
    throw new Error('Le catalogue validé doit contenir au moins une référence de blocage.')
  }

  return { ...manifest, records }
}

function profilesMatch(left: ScreeningProfile, right: ScreeningProfile) {
  return left.windowLength === right.windowLength
    && left.reviewThreshold === right.reviewThreshold
    && left.blockThreshold === right.blockThreshold
    && left.policyVersion === right.policyVersion
    && left.jurisdiction === right.jurisdiction
}

function toReferenceSource(
  manifest: ReturnType<typeof validateManifest>,
): ScreeningReferenceSource {
  return {
    kind: manifest.kind,
    name: manifest.name,
    version: manifest.version,
    records: manifest.records.map(({ sequence, disposition }) => ({ sequence, disposition })),
  }
}

export function createProductionScreeningIndex(
  publicInput: unknown,
  validatedInput: unknown,
): ScreeningIndex {
  const publicCatalog = validateManifest(publicInput, 'public')
  const validatedCatalog = validateManifest(validatedInput, 'validated')

  if (publicCatalog.status !== 'active' || validatedCatalog.status !== 'active') {
    throw new Error(screeningCatalogErrorMessage())
  }
  if (publicCatalog.profile === null || validatedCatalog.profile === null) {
    throw new Error(screeningCatalogErrorMessage())
  }

  if (!profilesMatch(publicCatalog.profile, validatedCatalog.profile)) {
    throw new Error('Les catalogues n\'utilisent pas la même politique de screening.')
  }

  const profile: ScreeningProfile = publicCatalog.profile
  const engineReference = [
    localScreeningEngineVersion,
    `jurisdiction=${encodeURIComponent(profile.jurisdiction)}`,
    `policy=${profile.policyVersion}`,
    `public=${publicCatalog.version}:${publicCatalog.recordsSha256}`,
    `validated=${validatedCatalog.version}:${validatedCatalog.recordsSha256}`,
  ].join('|')

  return createScreeningIndex(
    [toReferenceSource(publicCatalog), toReferenceSource(validatedCatalog)],
    profile,
    engineReference,
  )
}

export function createSandboxScreeningIndex(): ScreeningIndex {
  const profile: ScreeningProfile = {
    windowLength: 12,
    reviewThreshold: 72,
    blockThreshold: 90,
    policyVersion: 'synthetic-v1',
    jurisdiction: 'sandbox',
  }

  return createScreeningIndex([
    {
      kind: 'synthetic',
      name: 'Synthetic sandbox fixtures',
      version: 'synthetic-v1',
      records: [
        { sequence: 'ACGTCAGTGCATGATCGTAGCTAAGCCTGATC', disposition: 'block' },
        { sequence: 'TTGCAATTGCAATTGCAATTGCAATTGC', disposition: 'review' },
      ],
    },
  ], profile, `${localScreeningEngineVersion}|environment=sandbox|fixtures=synthetic-v1`)
}

export function screeningCatalogErrorMessage() {
  return 'Le screening de production reste fermé tant que data/screening/public-catalog.json et data/screening/validated-catalog.json ne sont pas actifs, ne contiennent pas de séquences autorisées et ne partagent pas un profil de politique valide. Les citations bibliographiques et manifestes en attente ne produisent aucun verdict.'
}

export function getScreeningCatalogLimits() {
  return { maxCatalogRecords, maxCatalogBases }
}
