import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [version, sha256] = process.argv.slice(2)
if (!version || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  throw new Error('Provide a semantic package version, such as 0.1.0.')
}
if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) {
  throw new Error('Provide the release archive SHA-256 digest.')
}

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const formulaPath = resolve(projectRoot, 'Formula/bioguard-core.rb')
const formula = `class BioguardCore < Formula
  desc "Standalone BioGuard Core local screening CLI"
  homepage "https://github.com/l00e00b00i00g00/bioguard-core"
  url "https://github.com/l00e00b00i00g00/bioguard-core/releases/download/v${version}/bioguard-core-v${version}.tar.gz"
  sha256 "${sha256}"
  license "Apache-2.0"

  depends_on "node"

  def install
    libexec.install "bioguard-core.cjs"
    libexec.install "data"
    libexec.install "LICENSE"
    (bin/"bioguard").write_env_script libexec/"bioguard-core.cjs",
      "BIOGUARD_CATALOG_DIR" => "#{libexec}/data/screening"
  end

  test do
    assert_match "Usage:", shell_output("#{bin}/bioguard help")
  end
end
`

await mkdir(dirname(formulaPath), { recursive: true })
await writeFile(formulaPath, formula)
process.stdout.write(`Updated ${formulaPath} for v${version}.\n`)
