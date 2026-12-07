const fs = require('fs')
const path = require('path')

const PLATFORM_PREFIXES = {
  linux: 'linux',
  mac: 'mac',
  windows: 'win'
}

/**
 * `CHERRY_PORTABLE_MARKER=1` switches the Windows zip into an extract-and-run
 * package (see portable-marker.js). The shared `win.artifactName` still says
 * `-setup`, which would tell users to run a zip instead of extracting it.
 */
const PORTABLE_MARKER_ENV = 'CHERRY_PORTABLE_MARKER'

function portableZipName(file) {
  // The `.blockmap` sibling (if one is produced) must follow the archive, or the
  // differential update reader would look for a file that no longer exists.
  return path.join(path.dirname(file), path.basename(file).replace(/-setup\.zip(\.blockmap)?$/, '-portable.zip$1'))
}

const ARCH_ALIASES = {
  aarch64: 'arm64',
  amd64: 'x64',
  arm64: 'arm64',
  x64: 'x64',
  x86_64: 'x64'
}

function normalizeArtifactFilePath(file, productName, version, platform) {
  const normalizedFileName = path.basename(file).replace(/ /g, '-')
  const normalizedProductName = productName.replace(/ /g, '-')
  const productVersionPrefix = `${normalizedProductName}-${version}-`
  const platformPrefix = PLATFORM_PREFIXES[platform]

  // Update manifests and unrelated files must keep their stable names. Only
  // electron-builder artifacts carrying this app's product + version prefix
  // participate in the public release-asset naming contract.
  if (!platformPrefix || !normalizedFileName.startsWith(productVersionPrefix)) {
    return path.join(path.dirname(file), normalizedFileName)
  }

  let artifactSuffix = normalizedFileName.slice(productVersionPrefix.length)
  artifactSuffix = artifactSuffix.replace(/^(?:win|windows|mac|linux)-/, '')

  const archMatch = /^(aarch64|amd64|arm64|x64|x86_64)(?=[.-])/.exec(artifactSuffix)
  if (archMatch) {
    artifactSuffix = `${ARCH_ALIASES[archMatch[1]]}${artifactSuffix.slice(archMatch[1].length)}`
  }

  return path.join(path.dirname(file), `${normalizedProductName}-${version}-${platformPrefix}-${artifactSuffix}`)
}

function artifactBuildCompleted(buildResult) {
  const oldFilePath = buildResult.file
  const platform = buildResult.packager.platform.name
  let newFilePath = normalizeArtifactFilePath(
    oldFilePath,
    buildResult.packager.appInfo.productName,
    buildResult.packager.appInfo.version,
    platform
  )
  if (process.env[PORTABLE_MARKER_ENV] === '1' && platform === 'windows') {
    newFilePath = portableZipName(newFilePath)
  }

  if (oldFilePath === newFilePath) return

  fs.renameSync(oldFilePath, newFilePath)
  buildResult.file = newFilePath
  if (buildResult.safeArtifactName != null) {
    buildResult.safeArtifactName = path.basename(newFilePath)
  }
  console.log(`[artifact build completed] renamed ${oldFilePath} to ${newFilePath}`)
}

exports.ARCH_ALIASES = ARCH_ALIASES
exports.PLATFORM_PREFIXES = PLATFORM_PREFIXES
exports.normalizeArtifactFilePath = normalizeArtifactFilePath
exports.default = artifactBuildCompleted
