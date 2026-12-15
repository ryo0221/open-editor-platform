// One immutable namespace for the canvas, editors, styles, workers and lazy imports.
// Include names and bytes, independent of the checkout path and filesystem order.
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export function assetVersion(files) {
  const hash = createHash('sha256');
  for (const name of Object.keys(files).sort()) {
    if (!/^(chunks\/)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.(js|css)$/.test(name))
      throw Error('Unexpected static asset');
    hash.update(name).update('\0').update(createHash('sha256').update(files[name]).digest());
  }
  return hash.digest('hex');
}

export async function checkStatic(dir) {
  const list = async (sub) => {
    const path = join(dir, sub);
    if (!(await lstat(path)).isDirectory()) throw Error('Unexpected static directory');
    return readdir(path, { withFileTypes: true });
  };
  const root = await list('');
  if (root.length !== 1 || root[0].name !== 'edit') throw Error('Unexpected static asset');
  const versions = await list('edit');
  if (versions.length !== 1 || !/^[a-f0-9]{64}$/.test(versions[0].name))
    throw Error('Unexpected static version');
  const version = versions[0].name;
  const files = Object.create(null);
  async function visit(prefix) {
    const sub = 'edit/' + version + '/' + prefix;
    for (const entry of await list(sub)) {
      if (!prefix && entry.name === 'chunks' && entry.isDirectory()) await visit('chunks/');
      else if (entry.isFile())
        files[prefix + entry.name] = await readFile(join(dir, sub, entry.name));
      else throw Error('Unexpected static asset');
    }
  }
  await visit('');
  if (assetVersion(files) !== version || !files['canvas.js'] || !files['canvas.css'])
    throw Error('Static version mismatch');
  return '/edit/' + version + '/';
}

export async function publishStatic(dir, files) {
  const version = assetVersion(files);
  const path = join(dir, 'edit', version);
  await mkdir(path, { recursive: true });
  for (const [name, contents] of Object.entries(files)) {
    const file = join(path, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents, { flag: 'wx' });
  }
  return checkStatic(dir);
}

// The HTML is assembled by auth. A valid directory from a different build is still wrong.
export async function checkPublication(output) {
  const prefix = await checkStatic(join(output, 'static'));
  const script = await readFile(join(output, 'auth.js'), 'utf8');
  for (const name of ['canvas.js', 'canvas.css'])
    if (!script.includes(prefix + name)) throw Error('Auth and editor versions differ');
  return prefix;
}
