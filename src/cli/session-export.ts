import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { SessionArchive } from '../core/session-export.js';
import { ansi } from './ansi.js';

export async function saveSessionArchive(cwd: string, archive: SessionArchive, out?: string): Promise<void> {
  const name = out || archive.filename;
  const destination = resolve(cwd, /\.zip$/i.test(name) ? name : name + '.zip');
  const temp = join(dirname(destination), '.stormic-' + randomUUID() + '.tmp');
  const file = await open(temp, 'wx', 0o600);
  try {
    await pipeline(archive.stream, file.createWriteStream());
    await rename(temp, destination);
  } catch (err) {
    await file.close().catch(() => {});
    await unlink(temp).catch(() => {});
    throw err;
  }
  console.log(ansi.green('✔ 已导出讨论归档至：' + destination));
}
