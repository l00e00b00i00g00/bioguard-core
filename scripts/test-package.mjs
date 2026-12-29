import assert from 'node:assert/strict'
import { access, readFile, readdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageDirectory = projectRoot
const distributionDirectory = resolve(packageDirectory, 'dist')
const executable = resolve(distributionDirectory, 'bioguard-core.cjs')
const sample = '>synthetic-cli-check\nACGTCAGTGCATGATCGTAGCTAAGCCTGATC\n'

await Promise.all([
  access(executable),
  access(resolve(distributionDirectory, 'LICENSE')),
  access(resolve(distributionDirectory, 'THIRD_PARTY_LICENSES/zod-MIT.txt')),
  access(resolve(distributionDirectory, 'data/screening/public-catalog.json')),
  access(resolve(distributionDirectory, 'data/screening/validated-catalog.json')),
])

const distributionEntries = (await readdir(distributionDirectory)).sort()
assert.deepEqual(
  distributionEntries,
  ['LICENSE', 'THIRD_PARTY_LICENSES', 'bioguard-core.cjs', 'data'],
  'dist must not contain stale or duplicate artifacts',
)

const readme = await readFile(resolve(packageDirectory, 'README.md'), 'utf8')
assert.doesNotMatch(readme, /<\|[a-z]+\|>|\/Users\//, 'the published README must not contain tool output or local paths')

const zodLicense = await readFile(resolve(distributionDirectory, 'THIRD_PARTY_LICENSES/zod-MIT.txt'), 'utf8')
assert.match(zodLicense, /MIT License/)

const help = spawnSync(process.execPath, [executable, 'help'], { encoding: 'utf8' })
assert.equal(help.status, 0, help.stderr)
assert.match(help.stdout, /bioguard screen --input/)

const sandbox = spawnSync(process.execPath, [executable, 'screen', '--input', '-', '--mode', 'sandbox'], {
  cwd: tmpdir(),
  encoding: 'utf8',
  input: sample,
})
assert.equal(sandbox.status, 0, sandbox.stderr)
assert.equal(JSON.parse(sandbox.stdout).mode, 'sandbox')
assert.equal(JSON.parse(sandbox.stdout).status, 'FLAGGED_FOR_REVIEW')

const production = spawnSync(process.execPath, [executable, 'screen', '--input', '-', '--mode', 'production'], {
  cwd: tmpdir(),
  encoding: 'utf8',
  env: { ...process.env, BIOGUARD_CATALOG_DIR: '' },
  input: sample,
})
assert.equal(production.status, 2)
assert.match(production.stderr, /Le screening de production reste fermé/)

const pack = spawnSync('npm', ['pack', '--dry-run', '--json'], {
  cwd: packageDirectory,
  encoding: 'utf8',
})
assert.equal(pack.status, 0, pack.stderr || pack.stdout)
const packJsonStart = pack.stdout.indexOf('[')
assert.notEqual(packJsonStart, -1, `unexpected npm pack output: ${pack.stdout}`)
const packOutput = JSON.parse(pack.stdout.slice(packJsonStart))
const packedFiles = packOutput[0].files.map((file) => file.path)
assert.ok(packedFiles.includes('dist/bioguard-core.cjs'))
assert.ok(packedFiles.includes('package.json'))
assert.ok(
  packedFiles.every((path) => !/(?:^|\/)[^/]* \d+(?:\.[^/]*)?$/.test(path)),
  'packed files must not contain duplicate space-suffixed artifacts',
)

process.stdout.write('BioGuard Core CLI package smoke tests passed.\n')
