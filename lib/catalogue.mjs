export const DOWNLOADS_REPOSITORY = 'Vijaysoni9097/engineersquare-downloads';
export const SOURCE_REPOSITORIES = {
  hisabpro: 'vijaysoni9097-stack/HisabPro',
  'pharma-erp': 'vijaysoni9097-stack/erp',
  karivo: 'vijaysoni9097-stack/karivo',
  kavora: 'vijaysoni9097-stack/RestraERP',
};
const sha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const version = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(value);
export function assert(condition, message) { if (!condition) throw new Error(message); }

export function validateCatalogue(input, productId) {
  assert(Object.hasOwn(SOURCE_REPOSITORIES, productId), 'Unknown application.');
  assert(input?.schemaVersion === 1 && input.productId === productId, 'Wrong catalogue identity.');
  assert(version(input.version) && sha(input.sourceCommit), 'Invalid version or source commit.');
  assert(typeof input.releaseTag === 'string' && input.releaseTag.startsWith(`${productId}-v${input.version}-`) && /^[A-Za-z0-9._+-]+$/.test(input.releaseTag), 'Invalid release tag.');
  assert(typeof input.buildStartedAt === 'string' && Number.isFinite(Date.parse(input.buildStartedAt)), 'Missing build time.');
  assert(Array.isArray(input.files) && input.files.length === 2, 'A Windows and Mac pair is required.');
  const files = input.files.map(file => {
    assert(file.productId === productId && file.version === input.version && file.sourceCommit === input.sourceCommit, 'Mixed application, version or source.');
    assert((file.platform === 'windows' && file.architecture === 'x64') || (file.platform === 'macos' && file.architecture === 'arm64'), 'Unsupported platform.');
    assert(typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256), 'Invalid checksum.');
    assert(Number.isSafeInteger(file.bytes) && file.bytes > 0 && file.bytes < 2 * 1024 ** 3, 'Invalid installer size.');
    const url = new URL(file.url);
    const prefix = `https://github.com/${DOWNLOADS_REPOSITORY}/releases/download/${input.releaseTag}/`;
    assert(url.href.startsWith(prefix) && !url.search && !url.hash && !url.username && !url.password, 'Unexpected download host or release.');
    const name = url.href.slice(prefix.length);
    assert(/^[A-Za-z0-9._+-]+$/.test(name) && (file.platform === 'windows' ? name.endsWith('.exe') : /\.(zip|dmg)$/.test(name)), 'Invalid installer filename.');
    assert(typeof file.buildUrl === 'string' && new RegExp(`^https://github\\.com/${SOURCE_REPOSITORIES[productId]}/actions/runs/\\d+$`).test(file.buildUrl), 'Invalid build evidence.');
    return { productId, platform: file.platform, architecture: file.architecture, version: file.version, sourceCommit: file.sourceCommit, buildUrl: file.buildUrl, url: url.href, sha256: file.sha256, bytes: file.bytes };
  });
  assert(new Set(files.map(file => file.platform)).size === 2, 'Duplicate platform.');
  return { schemaVersion: 1, productId, version: input.version, sourceCommit: input.sourceCommit, releaseTag: input.releaseTag, buildStartedAt: input.buildStartedAt, publishedAt: input.publishedAt, files };
}

export function canPromote(current, candidate) {
  if (!current) return true;
  assert(current.productId === candidate.productId, 'Cannot replace another application.');
  if (Date.parse(candidate.buildStartedAt) < Date.parse(current.buildStartedAt)) return false;
  if (Date.parse(candidate.buildStartedAt) === Date.parse(current.buildStartedAt) && candidate.sourceCommit !== current.sourceCommit) return false;
  return true;
}
