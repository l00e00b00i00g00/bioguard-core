import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packageJson = JSON.parse(await readFile(resolve(projectRoot, 'package.json'), 'utf8'))
const distributionDirectory = resolve(projectRoot, 'dist')
const outputPath = resolve(process.argv[2] ?? resolve(tmpdir(), `bioguard-core-v${packageJson.version}.tar.gz`))

const tarArchive = execFileSync('tar', [
  '--sort=name',
  '--mtime=@0',
  '--owner=0',
  '--group=0',
  '--numeric-owner',
  '--format=ustar',
  '-cf',
  '-',
  '-C',
  distributionDirectory,
  '.',
], { maxBuffer: 100 * 1024 * 1024 })

await mkdir(dirname(outputPath), { recursive: true })
await writeFile(outputPath, gzipSync(tarArchive, { level: 9, mtime: 0 }))
process.stdout.write(`${outputPath}\n`)
