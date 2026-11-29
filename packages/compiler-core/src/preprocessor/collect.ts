/**
 * Async include-closure loader for hosts whose file access is async
 * (browser File System Access / OPFS / HTTP VFS). Walks `#include`s with
 * the same lookup rules as the preprocessor (current dir, then
 * `includePaths`, each with a case-insensitive fallback), loads every
 * file it finds, and returns a sync reader + listDir backed by what it
 * loaded — ready to pass to `compileSource`.
 *
 * Missing includes are not an error here: the preprocessor reports them
 * with a source position when it runs.
 */
import { posixPath, scanIncludes, type PathOps } from './preprocessor.js';

export interface AsyncFileSource {
  /** Decoded contents of `absPath`, or `undefined` if it doesn't exist. */
  readFile(absPath: string): Promise<string | undefined>;
  /** Entry names in `dir`, or `undefined` if it doesn't exist. */
  listDir?(dir: string): Promise<readonly string[] | undefined>;
}

export interface CollectedIncludes {
  /** Absolute path → decoded contents, for every resolved include. */
  readonly files: ReadonlyMap<string, string>;
  readonly fileReader: (absPath: string) => string | undefined;
  readonly listDir: (dir: string) => readonly string[] | undefined;
}

export async function collectIncludes(
  source: string,
  options: {
    filePath?: string;
    includePaths?: string[];
    path?: PathOps;
    files: AsyncFileSource;
    /** Already-known contents (e.g. unsaved editor buffers), by absolute path. */
    overlay?: ReadonlyMap<string, string>;
  },
): Promise<CollectedIncludes> {
  const path = options.path ?? posixPath;
  const files = new Map<string, string>();
  const missing = new Set<string>();
  const dirs = new Map<string, readonly string[] | undefined>();

  const read = async (abs: string): Promise<string | undefined> => {
    if (files.has(abs)) return files.get(abs);
    if (missing.has(abs)) return undefined;
    const text = options.overlay?.get(abs) ?? (await options.files.readFile(abs));
    if (text === undefined) missing.add(abs);
    else files.set(abs, text);
    return text;
  };
  const list = async (dir: string): Promise<readonly string[] | undefined> => {
    if (!dirs.has(dir)) dirs.set(dir, await options.files.listDir?.(dir));
    return dirs.get(dir);
  };

  const roots = (options.includePaths ?? []).map((p) => path.resolve(p));
  const locate = async (name: string, current: string): Promise<string | undefined> => {
    if (path.isAbsolute(name)) return (await read(name)) !== undefined ? name : undefined;
    const search = current === '<source>' ? roots : [path.dirname(current), ...roots];
    for (const root of search) {
      const candidate = path.resolve(root, name);
      if ((await read(candidate)) !== undefined) return candidate;
      const dir = path.dirname(candidate);
      const want = candidate.slice(dir.length).replace(/^[/\\]/, '').toLowerCase();
      const hit = (await list(dir))?.find((e) => e.toLowerCase() === want);
      if (hit) {
        const abs = path.resolve(dir, hit);
        if ((await read(abs)) !== undefined) return abs;
      }
    }
    return undefined;
  };

  const seen = new Set<string>();
  const walk = async (text: string, current: string): Promise<void> => {
    for (const name of scanIncludes(text)) {
      const abs = await locate(name, current);
      if (!abs || seen.has(abs)) continue;
      seen.add(abs);
      await walk(files.get(abs) ?? '', abs);
    }
  };
  const entry = options.filePath ? path.resolve(options.filePath) : '<source>';
  await walk(source, entry);

  return {
    files,
    fileReader: (abs) => files.get(abs),
    listDir: (dir) => dirs.get(dir),
  };
}
