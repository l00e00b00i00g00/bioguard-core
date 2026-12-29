import { chmod, copyFile, mkdir, rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const distributionDirectory = resolve(projectRoot, 'dist')
const thirdPartyLicenseDirectory = resolve(distributionDirectory, 'THIRD_PARTY_LICENSES')

await rm(distributionDirectory, { recursive: true, force: true })
await mkdir(resolve(distributionDirectory, 'data/screening'), { recursive: true })
await mkdir(thirdPartyLicenseDirectory, { recursive: true })

await build({
  entryPoints: [resolve(projectRoot, 'src/cli.ts')],
  outfile: resolve(distributionDirectory, 'bioguard-core.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  banner: { js: '#!/usr/bin/env node' },
  sourcemap: false,
})

await Promise.all([
  copyFile(resolve(projectRoot, 'LICENSE'), resolve(distributionDirectory, 'LICENSE')),
  copyFile(
    resolve(projectRoot, 'node_modules/zod/LICENSE'),
    resolve(thirdPartyLicenseDirectory, 'zod-MIT.txt'),
  ),
  copyFile(
    resolve(projectRoot, 'data/screening/public-catalog.json'),
    resolve(distributionDirectory, 'data/screening/public-catalog.json'),
  ),
  copyFile(
    resolve(projectRoot, 'data/screening/validated-catalog.json'),
    resolve(distributionDirectory, 'data/screening/validated-catalog.json'),
  ),
  chmod(resolve(distributionDirectory, 'bioguard-core.cjs'), 0o755),
])

process.stdout.write(`Built BioGuard Core CLI at ${distributionDirectory}\n`)
