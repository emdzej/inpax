/**
 * INPA preprocessor — handles `#include` and `#pragma`. Comments are
 * left intact for the lexer to skip.
 *
 * Browser-safe: file access goes through the injected `fileReader` /
 * `listDir` hooks and path handling through `path` (POSIX by default).
 * The Node entry point (`src/index.ts`) wires these to `node:fs` /
 * `node:path`; browser hosts pre-load the include closure into memory
 * (see `collectIncludes`) and pass a map-backed reader.
 */

export class PreprocessorError extends Error {
  constructor(
    message: string,
    public readonly file: string,
    public readonly line: number,
  ) {
    super(`${file}:${line}: ${message}`);
    this.name = 'PreprocessorError';
  }
}

/** Minimal path operations the preprocessor needs. */
export interface PathOps {
  isAbsolute(p: string): boolean;
  dirname(p: string): string;
  /** Resolve `segments` left-to-right into an absolute, normalised path. */
  resolve(...segments: string[]): string;
}

/** POSIX path ops with no Node dependency. Paths are `/`-separated. */
export const posixPath: PathOps = {
  isAbsolute: (p) => p.startsWith('/'),
  dirname: (p) => {
    const norm = p.replace(/\\/g, '/');
    const i = norm.lastIndexOf('/');
    if (i < 0) return '.';
    if (i === 0) return '/';
    return norm.slice(0, i);
  },
  resolve: (...segments) => {
    let parts: string[] = [];
    for (const seg of segments) {
      const s = seg.replace(/\\/g, '/');
      if (s.startsWith('/')) parts = [];
      for (const part of s.split('/')) {
        if (part === '' || part === '.') continue;
        if (part === '..') parts.pop();
        else parts.push(part);
      }
    }
    return '/' + parts.join('/');
  },
};

export interface PreprocessOptions {
  /**
   * Absolute path of the source file being compiled. When set, the
   * preprocessor searches this file's directory first for `#include`s
   * before falling back to `includePaths`.
   */
  filePath?: string;
  /** Additional roots to search for `#include` after the current dir. */
  includePaths?: string[];
  /**
   * Source encoding for the Node entry's default disk reader. Ignored
   * here — a custom `fileReader` does its own decoding.
   */
  encoding?: string;
  /** Returns the decoded file at `absPath`, or `undefined` if absent. */
  fileReader?: (absPath: string) => string | undefined;
  /**
   * Lists entry names in `dir` — enables the case-insensitive include
   * fallback (`#include "BMW_STD.H"` vs on-disk `bmw_std.h`).
   */
  listDir?: (dir: string) => readonly string[] | undefined;
  /** Path semantics; defaults to `posixPath`. */
  path?: PathOps;
}

/** Where a line of preprocessed output came from. */
export interface SourceOrigin {
  /** Absolute path of the originating file, or `<source>`. */
  readonly file: string;
  /** 1-based line within that file. */
  readonly line: number;
}

export interface PreprocessResult {
  readonly text: string;
  /** `origins[i]` is the origin of output line `i + 1`. */
  readonly origins: readonly SourceOrigin[];
  /** Every file pulled in via `#include`, in first-use order. */
  readonly includes: readonly string[];
}

const INCLUDE_RE = /^\s*#\s*include\s+"([^"]+)"\s*$/;
const ANGLE_INCLUDE_RE = /^\s*#\s*include\s+<([^>]+)>\s*$/;
const PRAGMA_RE = /^\s*#\s*pragma\b/;
const OTHER_DIRECTIVE_RE = /^\s*#/;

/** Include names referenced by `source` (no resolution). */
export function scanIncludes(source: string): string[] {
  const out: string[] = [];
  for (const raw of source.split('\n')) {
    const m = raw.match(INCLUDE_RE) ?? raw.match(ANGLE_INCLUDE_RE);
    if (m) out.push(m[1]);
  }
  return out;
}

export class Preprocessor {
  private readonly includePaths: string[];
  private readonly fileReader: (path: string) => string | undefined;
  private readonly listDir?: (dir: string) => readonly string[] | undefined;
  private readonly path: PathOps;
  /** Stack of files currently being included — used for cycle detection. */
  private readonly stack: string[] = [];
  private readonly includes: string[] = [];

  constructor(options: PreprocessOptions = {}) {
    this.path = options.path ?? posixPath;
    this.includePaths = (options.includePaths ?? []).map((p) => this.path.resolve(p));
    this.fileReader = options.fileReader ?? (() => undefined);
    this.listDir = options.listDir;
  }

  /**
   * Preprocess a source string. If `filePath` is given, includes are
   * resolved relative to it first (then `includePaths`).
   */
  process(source: string, filePath?: string): string {
    return this.run(source, filePath).text;
  }

  /** Like `process`, plus the per-line origin map and include list. */
  run(source: string, filePath?: string): PreprocessResult {
    const absPath = filePath ? this.path.resolve(filePath) : '<source>';
    const lines: string[] = [];
    const origins: SourceOrigin[] = [];
    this.processSource(source, absPath, lines, origins);
    return { text: lines.join('\n'), origins, includes: [...this.includes] };
  }

  private processSource(
    source: string,
    absPath: string,
    out: string[],
    origins: SourceOrigin[],
  ): void {
    if (this.stack.includes(absPath)) {
      throw new PreprocessorError(
        `include cycle: ${[...this.stack, absPath].join(' -> ')}`,
        absPath,
        0,
      );
    }
    this.stack.push(absPath);
    try {
      const lines = source.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const origin = { file: absPath, line: i + 1 };
        const m = raw.match(INCLUDE_RE) ?? raw.match(ANGLE_INCLUDE_RE);
        if (m) {
          const included = this.locate(m[1], absPath);
          if (!included) {
            throw new PreprocessorError(`cannot find include "${m[1]}"`, absPath, i + 1);
          }
          const content = this.fileReader(included);
          if (content === undefined) {
            throw new PreprocessorError(`cannot read include "${included}"`, absPath, i + 1);
          }
          if (!this.includes.includes(included)) this.includes.push(included);
          this.processSource(content, included, out, origins);
          continue;
        }
        // Pragmas and unknown directives are dropped (blank line keeps
        // numbering stable). INPACOMP tolerates several non-standard
        // `#` directives in BMW-shipped headers; none is load-bearing.
        out.push(PRAGMA_RE.test(raw) || OTHER_DIRECTIVE_RE.test(raw) ? '' : raw);
        origins.push(origin);
      }
    } finally {
      this.stack.pop();
    }
  }

  /** Absolute path of include `name` seen from `currentFile`, if found. */
  locate(name: string, currentFile: string): string | undefined {
    const p = this.path;
    if (p.isAbsolute(name)) {
      return this.fileReader(name) !== undefined ? name : undefined;
    }
    const roots: string[] = [];
    if (currentFile !== '<source>') roots.push(p.dirname(currentFile));
    roots.push(...this.includePaths);
    for (const root of roots) {
      const candidate = p.resolve(root, name);
      if (this.fileReader(candidate) !== undefined) return candidate;
      // Header filenames in BMW scripts are upper/lowercase
      // inconsistently (`BMW_STD.H` vs on-disk `bmw_std.h`).
      const ci = this.caseInsensitiveSibling(candidate);
      if (ci && this.fileReader(ci) !== undefined) return ci;
    }
    return undefined;
  }

  private caseInsensitiveSibling(absPath: string): string | undefined {
    if (!this.listDir) return undefined;
    const dir = this.path.dirname(absPath);
    const target = absPath.slice(dir.length).replace(/^[/\\]/, '').toLowerCase();
    const entries = this.listDir(dir);
    if (!entries) return undefined;
    for (const entry of entries) {
      if (entry.toLowerCase() === target) return this.path.resolve(dir, entry);
    }
    return undefined;
  }
}

export function preprocess(source: string, options: PreprocessOptions = {}): string {
  return new Preprocessor(options).process(source, options.filePath);
}
