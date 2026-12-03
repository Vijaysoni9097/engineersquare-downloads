import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { assert } from './catalogue.mjs';

export async function digestFile(file) {
  const digest = crypto.createHash('sha256'); let bytes = 0;
  for await (const chunk of fs.createReadStream(file)) { digest.update(chunk); bytes += chunk.length; }
  return { sha256: digest.digest('hex'), bytes };
}

export async function normalizePackages(manifest, directory, productId, sourceCommit) {
  assert((manifest.productId || manifest.product) === productId && manifest.sourceCommit === sourceCommit, 'Wrong release identity or source.');
  assert(typeof manifest.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(manifest.version), 'Invalid release version.');
  const packages = manifest.files || manifest.packages;
  assert(Array.isArray(packages) && packages.length === 2, 'Exactly two platform packages are required.');
  const normalized = [];
  for (const item of packages) {
    assert(item.sourceDirty !== true && (!item.sourceCommit || item.sourceCommit === sourceCommit), 'Uncommitted or mixed source package.');
    assert(item.version === manifest.version, 'Mixed package versions.');
    const name = item.fileName || item.file;
    assert(typeof name === 'string' && path.basename(name) === name && /^[A-Za-z0-9._+-]+$/.test(name), 'Unsafe package filename.');
    const file = path.join(directory, name);
    assert(fs.lstatSync(file).isFile() && !fs.lstatSync(file).isSymbolicLink(), 'Package must be a regular file.');
    const actual = await digestFile(file);
    assert(actual.sha256 === item.sha256 && actual.bytes === item.bytes, 'Package checksum or size mismatch.');
    const architecture = item.architecture || (item.runtime === 'win-x64' ? 'x64' : item.runtime === 'osx-arm64' ? 'arm64' : null);
    assert((item.platform === 'windows' && architecture === 'x64' && name.endsWith('.exe')) || (item.platform === 'macos' && architecture === 'arm64' && /\.(zip|dmg)$/.test(name)), 'Invalid platform package.');
    normalized.push({ productId, platform: item.platform, architecture, version: manifest.version, sourceCommit, fileName: name, file, ...actual });
  }
  assert(new Set(normalized.map(item => item.platform)).size === 2, 'Both Windows and Mac are required.');
  return normalized;
}
