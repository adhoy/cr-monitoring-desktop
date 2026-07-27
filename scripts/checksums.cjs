#!/usr/bin/env node
/**
 * Emit release/SHA256SUMS.txt for every installer artifact in release/.
 *
 * Until the installer is code-signed, a published checksum is the only way a
 * recipient can tell your build apart from a trojanised copy of it. Publish the
 * hash somewhere the .exe itself does not travel — a wiki page, a chat pinned
 * message, an email — because a hash file sitting next to the binary on the same
 * share can simply be rewritten alongside it.
 *
 * Verify on the receiving machine with:
 *   Get-FileHash '.\KPI Monitor Setup 1.9.0.exe' -Algorithm SHA256
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const releaseDir = path.join(__dirname, '..', 'release')
const ARTIFACT_RE = /\.(exe|dmg|AppImage|zip|msi)$/i

function sha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

async function main() {
  if (!fs.existsSync(releaseDir)) {
    console.error('No release/ directory — run `npm run build:win` first.')
    process.exit(1)
  }
  const files = fs.readdirSync(releaseDir).filter((f) => ARTIFACT_RE.test(f)).sort()
  if (!files.length) {
    console.error('No installer artifacts found in release/.')
    process.exit(1)
  }

  const lines = []
  for (const name of files) {
    const full = path.join(releaseDir, name)
    const digest = await sha256(full)
    const sizeMb = (fs.statSync(full).size / (1024 * 1024)).toFixed(1)
    // Two spaces before the name matches the sha256sum(1) format, so the file
    // can also be checked with `sha256sum -c SHA256SUMS.txt`.
    lines.push(`${digest}  ${name}`)
    console.log(`${digest}  ${name}  (${sizeMb} MB)`)
  }

  const out = path.join(releaseDir, 'SHA256SUMS.txt')
  fs.writeFileSync(out, lines.join('\n') + '\n', 'utf-8')
  console.log(`\nWrote ${out}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
