import { normalizeName } from '../passkeys/name.mjs';
// Offline operator tool. No database client, secret output or network calls.
import { randomBytes, createHash } from 'node:crypto';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { fileURLToPath, URL } from 'node:url';
import { relative, join } from 'node:path';
import process from 'node:process';
const random = () => randomBytes(32).toString('base64url');
export function invitation(displayName) {
  const subject = random(),
    code = random();
  const data = JSON.stringify({
    handle: random(),
    ...(displayName === undefined ? {} : { displayName: normalizeName(displayName) }),
    keys: [],
    invite: { hash: createHash('sha256').update(code).digest('hex'), until: Date.now() + 180000 },
  });
  return {
    subject,
    code,
    sql: `INSERT INTO identity VALUES ('${subject}',1);
INSERT INTO accounts VALUES ('${subject}',0,'invite','${data.replaceAll("'", "''")}');\n`,
  };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const base = await realpath(process.argv[2]);
  if (!relative(fileURLToPath(new URL('../../../../', import.meta.url)), base).startsWith('../'))
    throw Error('Use an external directory');
  const { subject, code, sql } = invitation(process.argv[3]);
  const dir = join(base, 'invitation');
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, 'issue.sql'), sql, { flag: 'wx', mode: 0o600 });
  await writeFile(join(dir, 'private.txt'), subject + '\n' + code + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
}
