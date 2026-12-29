import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const files = ['public-catalog.json', 'validated-catalog.json']
const now = Date.now()

for (const file of files) {
  const path = resolve(process.cwd(), 'data', 'screening', file)
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  const validUntil = Date.parse(manifest.validUntil)
  const status = manifest.status

  console.log(`${file}: status=${status} validUntil=${manifest.validUntil}`)

  if (status === 'pending' && file === 'validated-catalog.json') {
    console.log('  validated catalog is pending; production screening remains fail-closed.')
  }

  if (Number.isNaN(validUntil) || validUntil <= now) {
    console.error(`  ERROR: ${file} is expired or has an invalid validity window.`)
    process.exit(1)
  }
}

console.log('Catalog manifest status check passed.')