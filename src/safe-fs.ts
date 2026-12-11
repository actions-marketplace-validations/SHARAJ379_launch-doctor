import { randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Reading Launch Doctor's own files (.launchdoctorignore, the baseline, and the config file planned for R7) from a
 * project that may be hostile.
 *
 * Only a regular file is read. A symlink (which could point outside the project, or at /dev/zero), a FIFO (opening
 * one blocks until someone writes to it), a device or a folder counts as no file at all. The file is checked
 * before it is opened, opened without following links or blocking where the OS supports that, and checked again
 * once open, so swapping it in between doesn't help.
 */
export function readRegularFile(
  path: string,
  maxBytes: number,
  decode: (bytes: Buffer) => string | null = (bytes) => bytes.toString('utf8'),
): string | null {
  let before: ReturnType<typeof lstatSync>;
  try {
    before = lstatSync(path);
  } catch {
    return null;
  }
  if (!before.isFile() || before.size > maxBytes) return null;
  let fd: number;
  try {
    // O_NOFOLLOW and O_NONBLOCK don't exist on Windows (they are undefined there, so they add nothing).
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const after = fstatSync(fd);
    if (!after.isFile() || after.size > maxBytes || after.ino !== before.ino || after.dev !== before.dev) return null;
    return decode(readFileSync(fd));
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * Write `content` to `path`, which must be a regular file or not exist yet. A symlink planted in a project (say,
 * LAUNCH_FIXES.md pointing at ~/.bashrc) would otherwise make a scan overwrite a file outside it, so a link, FIFO,
 * device or folder there is refused with an error instead.
 *
 * The content goes to a temp file in the same folder, which is then renamed over `path`: a reader, or a second scan,
 * sees the old file or the new one, never half of one.
 */
export function writeRegularFile(path: string, content: string): void {
  const kind = entryKind(path);
  if (kind !== 'file' && kind !== 'missing') {
    throw new Error('it is a link or a special file, not a regular file, so it was not overwritten');
  }
  let mode: number | undefined;
  if (kind === 'file') {
    const st = lstatSync(path);
    // Renaming over a read-only file would succeed on Linux and macOS; it was refused before, so it still is.
    accessSync(path, constants.W_OK);
    mode = st.mode & 0o7777;
  }
  const temp = writeTemp(path, content);
  try {
    if (mode !== undefined) chmodSync(temp, mode);
    renameOver(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/** Create `path` with `content`, or fail with EEXIST when something is already there. */
export function createRegularFile(path: string, content: string): void {
  const temp = writeTemp(path, content);
  try {
    try {
      linkSync(temp, path); // appears complete, and never replaces
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
      // A filesystem without hard links.
      writeFileSync(path, content, { flag: 'wx' });
    }
  } finally {
    rmSync(temp, { force: true });
  }
}

function writeTemp(path: string, content: string): string {
  const temp = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(temp, content, { flag: 'wx', mode: 0o666 });
  return temp;
}

/** On Windows a rename fails for a moment while another process (a scanner, an editor) has the target open. */
function renameOver(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 50 || !['EPERM', 'EACCES', 'EBUSY'].includes(code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(5 + attempt * 5, 50));
    }
  }
}

/** What kind of entry `path` is, without following a link or opening it. */
export function entryKind(path: string): 'file' | 'dir' | 'other' | 'missing' {
  try {
    const st = lstatSync(path);
    return st.isFile() ? 'file' : st.isDirectory() ? 'dir' : 'other';
  } catch {
    return 'missing';
  }
}

/**
 * The full path of `rel` (written with "/") inside `root`, after making its folders like `mkdir -p`. A folder on the
 * way that already exists as a link (a symlink, or a junction on Windows), a file or a special file is refused with an
 * error: a project can't make Launch Doctor write outside it by shipping `.launchdoctor`, `.github` or `.claude` as a
 * link to another folder. (writeRegularFile checks only the file itself.)
 */
export function pathInside(root: string, rel: string): string {
  let dir = root;
  for (const part of rel.split('/').slice(0, -1)) {
    dir = join(dir, part);
    const kind = entryKind(dir);
    if (kind === 'missing') mkdirSync(dir);
    else if (kind !== 'dir') {
      const shown = relative(root, dir).replace(/\\/g, '/');
      const what = kind === 'file' ? 'a file' : 'a link or a special file';
      throw new Error(`${shown} is ${what}, not a folder, so nothing was written into it`);
    }
  }
  return join(root, rel);
}

/** writeRegularFile for `rel` inside `root`, refusing any folder on the way that is a link (see pathInside). */
export function writeInside(root: string, rel: string, content: string): void {
  writeRegularFile(pathInside(root, rel), content);
}
