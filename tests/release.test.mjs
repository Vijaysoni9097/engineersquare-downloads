import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { validateCatalogue, canPromote } from '../lib/catalogue.mjs';
import { normalizePackages } from '../lib/packages.mjs';
import { findRelease, releaseDownloadUrl } from '../scripts/publish-release.mjs';

function catalogue() {
  const sourceCommit = 'a'.repeat(40), releaseTag = 'hisabpro-v1.0.4-aaaaaaa-r12-a1';
  return { schemaVersion: 1, productId: 'hisabpro', version: '1.0.4', sourceCommit, releaseTag, buildStartedAt: '2026-12-01T12:00:00Z', publishedAt: '2026-12-01T12:10:00Z', files: ['windows', 'macos'].map(platform => ({ productId: 'hisabpro', platform, architecture: platform === 'windows' ? 'x64' : 'arm64', version: '1.0.4', sourceCommit, sha256: 'b'.repeat(64), bytes: 100, buildUrl: 'https://github.com/vijaysoni9097-stack/HisabPro/actions/runs/12', url: `https://github.com/Vijaysoni9097/engineersquare-downloads/releases/download/${releaseTag}/HisabPro.${platform === 'windows' ? 'exe' : 'zip'}` })) };
}
test('accepts a complete verified same-source pair', () => assert.equal(validateCatalogue(catalogue(), 'hisabpro').files.length, 2));
for (const [name, change] of [
  ['missing platform', c => c.files.pop()],
  ['mixed source', c => c.files[1].sourceCommit = 'c'.repeat(40)],
  ['mixed versions', c => c.files[1].version = '1.0.3'],
  ['wrong application', c => c.files[1].productId = 'karivo'],
  ['duplicate platform', c => c.files[1] = {...c.files[0]}],
  ['untrusted download host', c => c.files[0].url = 'https://example.com/installer.exe'],
  ['different release tag', c => c.files[0].url = c.files[0].url.replace('-r12-', '-r13-')],
  ['invalid checksum', c => c.files[0].sha256 = 'invalid'],
  ['wrong build repository', c => c.files[0].buildUrl = c.files[0].buildUrl.replace('HisabPro', 'karivo')],
  ['oversized installer', c => c.files[0].bytes = 2 * 1024 ** 3],
]) test(`rejects ${name}`, () => { const c = catalogue(); change(c); assert.throws(() => validateCatalogue(c, 'hisabpro')); });
test('an older build cannot replace a newer public release', () => { const current = catalogue(), older = catalogue(); older.buildStartedAt = '2026-12-01T11:00:00Z'; assert.equal(canPromote(current, older), false); });
test('catalogue updates cannot overwrite another application', () => { const other = {...catalogue(), productId:'karivo'}; assert.throws(() => canPromote(catalogue(), other)); });
test('recovers a draft release that is absent from the by-tag endpoint', async () => {
 const draft={id:123,draft:true,tag_name:'hisabpro-v1.0.4-aaaaaaa-r12-a1'};
 const api=async route=>route.includes('/releases/tags/')?{status:404,data:{}}:{status:200,data:[draft]};
 assert.equal((await findRelease(api,'/repos/owner/downloads',draft.tag_name)).id,123);
});
test('uses the final tag URL instead of a temporary untagged draft URL',()=>{
 assert.equal(releaseDownloadUrl('hisabpro-v1.0.4-aaaaaaa-r12-a1','HisabPro.exe'),'https://github.com/Vijaysoni9097/engineersquare-downloads/releases/download/hisabpro-v1.0.4-aaaaaaa-r12-a1/HisabPro.exe');
 assert.throws(()=>releaseDownloadUrl('../other','app.exe'));
});
test('normalization detects changed installer bytes before publishing', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'es-release-test-'));
  try {
    const make = async (platform, fileName) => { const bytes = Buffer.from(platform); await fs.writeFile(path.join(root, fileName), bytes); return {platform,architecture:platform==='windows'?'x64':'arm64',version:'1.0.4',fileName,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}; };
    const manifest={productId:'hisabpro',version:'1.0.4',sourceCommit:'a'.repeat(40),files:[await make('windows','app.exe'),await make('macos','app.zip')]};
    assert.equal((await normalizePackages(manifest,root,'hisabpro',manifest.sourceCommit)).length,2);
    await fs.writeFile(path.join(root,'app.exe'),'changed');
    await assert.rejects(normalizePackages(manifest,root,'hisabpro',manifest.sourceCommit),/checksum/);
  } finally { await fs.rm(root,{recursive:true,force:true}); }
});
