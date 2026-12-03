import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DOWNLOADS_REPOSITORY, SOURCE_REPOSITORIES, assert, validateCatalogue, canPromote } from '../lib/catalogue.mjs';
import { normalizePackages } from '../lib/packages.mjs';

export function githubClient(token, fetcher = fetch) {
  assert(token, 'Publishing authentication is missing.');
  return async (route, method = 'GET', body, allowed = []) => {
    const response = await fetcher('https://api.github.com' + route, { method, redirect: 'error', signal: AbortSignal.timeout(60000), headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const data = response.status === 204 ? null : await response.json();
    if (!response.ok && !allowed.includes(response.status)) throw Error(`GitHub ${method} ${route.split('?')[0]}: ${response.status} ${data?.message || ''}`);
    return { status: response.status, data };
  };
}

export async function publishRelease(options) {
  const { productId, sourceCommit, directory, manifest, token, sourceToken, sourceRunId, sourceBranch, runAttempt = '1', seed = false } = options;
  const sourceRepository = SOURCE_REPOSITORIES[productId];
  assert(sourceRepository && /^[a-f0-9]{40}$/.test(sourceCommit) && /^\d+$/.test(String(sourceRunId)) && /^\d+$/.test(String(runAttempt)), 'Invalid publishing context.');
  const files = await normalizePackages(manifest, directory, productId, sourceCommit);
  const source = githubClient(sourceToken);
  const { data: run } = await source(`/repos/${sourceRepository}/actions/runs/${sourceRunId}`);
  assert(run.head_sha === sourceCommit && run.repository.full_name === sourceRepository, 'Build evidence does not match the packages.');
  if (seed) assert(run.conclusion === 'success', 'The migrated release must have successful build evidence.');
  else {
    assert(run.head_branch === sourceBranch && run.event !== 'pull_request', 'Publishing is limited to the release branch.');
    const { data: jobs } = await source(`/repos/${sourceRepository}/actions/runs/${sourceRunId}/jobs?per_page=100`);
    const verification = jobs.jobs.filter(job => /Build and verify|Verify (complete|matching)/.test(job.name));
    assert(verification.length >= 3 && verification.every(job => job.conclusion === 'success'), 'Both native builds and the complete-pair verification must succeed.');
  }
  async function stillCurrent() {
    if (seed) return true;
    const { data: branch } = await source(`/repos/${sourceRepository}/branches/${encodeURIComponent(sourceBranch)}`);
    return branch.commit.sha === sourceCommit;
  }
  if (!await stillCurrent()) { console.log('A newer source commit exists; keeping the current public downloads.'); return { skipped: true }; }
  const api = githubClient(token);
  const repo = `/repos/${DOWNLOADS_REPOSITORY}`;
  const tag = `${productId}-v${manifest.version}-${sourceCommit.slice(0, 7)}-r${sourceRunId}-a${runAttempt}`;
  const existing = await api(`${repo}/releases/tags/${tag}`, 'GET', undefined, [404]);
  const release = existing.status === 404 ? (await api(`${repo}/releases`, 'POST', { tag_name: tag, target_commitish: 'main', name: `${productId} ${manifest.version} · ${sourceCommit.slice(0, 7)}`, body: `Verified Windows x64 and Apple-silicon Mac packages.\n\nSource commit: ${sourceCommit}\nBuild: ${run.html_url}\n\nInitial test installers: Windows publisher verification and Apple notarization are not included.`, draft: true, prerelease: false, make_latest: 'false' })).data : existing.data;
  const uploadBase = release.upload_url.replace(/\{.*$/, '');
  assert(new URL(uploadBase).origin === 'https://uploads.github.com', 'Unexpected upload endpoint.');
  const assets = (await api(`${repo}/releases/${release.id}/assets?per_page=100`)).data;
  async function upload(name, data, size, hash, contentType) {
    const prior = assets.find(asset => asset.name === name);
    if (prior) {
      assert(prior.state === 'uploaded' && prior.size === size && (!hash || prior.digest === `sha256:${hash}`), 'Existing release asset differs; use a new build attempt.');
      return prior;
    }
    assert(release.draft, 'Published releases are never overwritten.');
    console.log(`Uploading ${productId}: ${name}`);
    const response = await fetch(`${uploadBase}?name=${encodeURIComponent(name)}`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(900000), headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': contentType, 'Content-Length': String(size) }, body: data, ...(typeof data === 'string' || Buffer.isBuffer(data) ? {} : { duplex: 'half' }) });
    const asset = await response.json();
    assert(response.ok, `Asset upload failed (${response.status}): ${asset.message || name}`);
    assert(asset.state === 'uploaded' && asset.size === size && (!hash || asset.digest === `sha256:${hash}`), 'GitHub asset digest or size does not match.');
    assets.push(asset); return asset;
  }
  const catalogue = { schemaVersion: 1, productId, version: manifest.version, sourceCommit, releaseTag: tag, buildStartedAt: run.run_started_at || run.created_at, publishedAt: release.created_at, files: [] };
  for (const file of files) {
    const asset = await upload(file.fileName, fs.createReadStream(file.file), file.bytes, file.sha256, file.platform === 'windows' ? 'application/vnd.microsoft.portable-executable' : file.fileName.endsWith('.zip') ? 'application/zip' : 'application/x-apple-diskimage');
    catalogue.files.push({ productId, platform: file.platform, architecture: file.architecture, version: manifest.version, sourceCommit, buildUrl: run.html_url, url: asset.browser_download_url, sha256: file.sha256, bytes: file.bytes });
  }
  validateCatalogue(catalogue, productId);
  const checksumText = files.map(file => `${file.sha256}  ${file.fileName}`).join('\n') + '\n';
  const publicManifest = JSON.stringify(catalogue, null, 2) + '\n';
  await upload('SHA256SUMS', Buffer.from(checksumText), Buffer.byteLength(checksumText), null, 'text/plain');
  await upload('release-manifest.json', Buffer.from(publicManifest), Buffer.byteLength(publicManifest), null, 'application/json');
  if (release.draft) await api(`${repo}/releases/${release.id}`, 'PATCH', { draft: false, make_latest: 'false' });
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!await stillCurrent()) { console.log('Newer source detected; release retained as history without replacing current downloads.'); return { skipped: true, release: release.html_url }; }
    const target = `${repo}/contents/catalogue/${productId}.json`;
    const current = await api(target + '?ref=main', 'GET', undefined, [404]);
    const previous = current.status === 404 ? null : validateCatalogue(JSON.parse(Buffer.from(current.data.content, 'base64').toString('utf8')), productId);
    if (!canPromote(previous, catalogue)) { console.log('A newer verified release is already live; keeping it.'); return { skipped: true, release: release.html_url }; }
    if (previous?.releaseTag === tag) { console.log('This verified release is already published.'); return catalogue; }
    const result = await api(target, 'PUT', { branch: 'main', message: `Publish ${productId} ${manifest.version} from ${sourceCommit.slice(0, 7)}`, content: Buffer.from(publicManifest).toString('base64'), ...(current.status === 404 ? {} : { sha: current.data.sha }) }, [409, 422]);
    if (result.status === 409 || result.status === 422) continue;
    console.log(`Published ${productId} ${manifest.version}: ${release.html_url}`); return catalogue;
  }
  throw Error('Catalogue changed concurrently; the previous working downloads were preserved. Retry publishing.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, list) => index % 2 === 0 ? [...pairs, [value.replace(/^--/, ''), list[index + 1]]] : pairs, []));
  publishRelease({ productId: args.product, directory: path.resolve(args.directory), manifest: JSON.parse(fs.readFileSync(args.manifest, 'utf8')), token: process.env.GH_TOKEN, sourceToken: process.env.SOURCE_TOKEN, sourceCommit: process.env.GITHUB_SHA, sourceRunId: process.env.GITHUB_RUN_ID, sourceBranch: process.env.GITHUB_REF_NAME, runAttempt: process.env.GITHUB_RUN_ATTEMPT }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
