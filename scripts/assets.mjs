import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const model = {
  path: 'playground/public/pose/pose_landmarker_lite.task',
  url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
  sha256: '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a',
};
const clip = {
  path: '.cache/validation/cdc-curls.webm',
  url: 'https://upload.wikimedia.org/wikipedia/commons/4/44/Muscle_Strengthening_at_Home_-_Bicep_Curls.webm',
  sha256: '33475133ca9947637f053fcfe60077b63bcc0bf667ae5fe4f33a675665506eff',
};

async function prepare({ path, url, sha256 }) {
  const check = bytes => createHash('sha256').update(bytes).digest('hex') === sha256;
  const cached = await readFile(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (cached && check(cached)) return;

  const response = await fetch(url, {
    headers: { 'User-Agent': 'Visent browser validation (https://github.com/myenimireddy/Visent)' },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`Asset download failed (${response.status}): ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!check(bytes)) throw new Error(`Asset checksum mismatch: ${url}`);

  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
}

await prepare(model);
await cp('node_modules/@mediapipe/tasks-vision/wasm', 'playground/public/pose/wasm', { recursive: true });
if (process.argv.includes('--clips')) await prepare(clip);
