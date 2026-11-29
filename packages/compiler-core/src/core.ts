/**
 * Browser-safe compiler surface — no Node imports. Re-exported by both
 * the Node entry (`index.ts`, which adds disk I/O + iconv decoding) and
 * the `./browser` subpath.
 */
export * from './ast/index.js';
export * from './lexer/index.js';
export * from './parser/index.js';
export * from './semantic/index.js';
export * from './codegen/index.js';
export * from './writer/index.js';
export * from './preprocessor/index.js';
export * from './target.js';

import { Preprocessor, PreprocessorError, type PreprocessOptions, type SourceOrigin } from './preprocessor/index.js';
import { tokenize, LexError } from './lexer/index.js';
import { parse, ParseError } from './parser/index.js';
import { analyze, SemanticError } from './semantic/index.js';
import { compile as runCodegen, CodegenError } from './codegen/index.js';
import { writeIpo } from './writer/index.js';
import { getTarget, type CompileTarget } from './target.js';
import type { Program } from './ast/index.js';

export interface CompileOptions {
  /** Absolute path of the source — anchors `#include` lookup. */
  filePath?: string;
  /** Search roots for `#include`, scanned after the source's own dir. */
  includePaths?: string[];
  /**
   * Encoding for `#include`d files read by the Node entry's default
   * disk reader. Ignored when `fileReader` is given.
   */
  encoding?: string;
  /** Include resolution: decoded contents of an absolute path. */
  fileReader?: PreprocessOptions['fileReader'];
  /** Directory listing for the case-insensitive include fallback. */
  listDir?: PreprocessOptions['listDir'];
  /** Path semantics (POSIX by default). */
  path?: PreprocessOptions['path'];
  /** Runtime the IPO is for. Default `inpa`. */
  target?: CompileTarget;
}

export type CompileStage = 'preprocess' | 'lex' | 'parse' | 'semantic' | 'codegen' | 'write';

export interface CompileDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly stage: CompileStage;
  /** Message without the `line:col:` prefix. */
  readonly message: string;
  /** Absolute path of the file the position is in, or `<source>`. */
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  /** 1-based. */
  readonly column: number;
}

export interface CompileResult {
  /** IPO bytes; absent when any error diagnostic was produced. */
  readonly bytes?: Uint8Array;
  readonly diagnostics: readonly CompileDiagnostic[];
  /** Parsed AST when parsing succeeded — useful for editor outlines. */
  readonly program?: Program;
  /** Files pulled in via `#include`. */
  readonly includes: readonly string[];
}

/**
 * Compile without throwing: every failure becomes a diagnostic mapped
 * back through `#include` expansion to the originating file and line.
 */
export function compileSource(source: string, options: CompileOptions = {}): CompileResult {
  const target = getTarget(options.target);
  const entryFile = options.filePath ?? '<source>';
  let origins: readonly SourceOrigin[] = [];
  let includes: readonly string[] = [];
  let program: Program | undefined;
  let stage: CompileStage = 'preprocess';
  try {
    const pre = new Preprocessor({
      includePaths: options.includePaths,
      fileReader: options.fileReader,
      listDir: options.listDir,
      path: options.path,
    }).run(source, options.filePath);
    origins = pre.origins;
    includes = pre.includes;
    stage = 'lex';
    const tokens = tokenize(pre.text);
    stage = 'parse';
    program = parse(tokens);
    stage = 'semantic';
    const symbols = analyze(program, target);
    stage = 'codegen';
    const result = runCodegen(symbols, target);
    stage = 'write';
    const bytes = writeIpo(result, target);
    return { bytes, diagnostics: [], program, includes };
  } catch (err) {
    return {
      diagnostics: [toDiagnostic(err, stage, origins, entryFile)],
      program,
      includes,
    };
  }
}

/** Compile and throw on the first error (CLI / test convenience). */
export function compile(source: string, options: CompileOptions = {}): Uint8Array {
  const preprocessed = new Preprocessor({
    includePaths: options.includePaths,
    fileReader: options.fileReader,
    listDir: options.listDir,
    path: options.path,
  }).process(source, options.filePath);
  const target = getTarget(options.target);
  const tokens = tokenize(preprocessed);
  const ast = parse(tokens);
  const symbols = analyze(ast, target);
  const result = runCodegen(symbols, target);
  return writeIpo(result, target);
}

function toDiagnostic(
  err: unknown,
  stage: CompileStage,
  origins: readonly SourceOrigin[],
  entryFile: string,
): CompileDiagnostic {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof PreprocessorError) {
    return {
      severity: 'error',
      stage,
      message: message.replace(/^.*?:\d+: /, ''),
      file: err.file,
      line: Math.max(1, err.line),
      column: 1,
    };
  }
  if (
    err instanceof LexError ||
    err instanceof ParseError ||
    err instanceof SemanticError ||
    err instanceof CodegenError
  ) {
    // Semantic errors with no source anchor (e.g. a missing entry
    // point) come as 1:1 — pin them to the entry file, not whatever
    // header happens to supply merged line 1.
    const synthetic = err instanceof SemanticError && err.line <= 1 && err.column <= 1;
    const origin = synthetic ? undefined : origins[err.line - 1];
    return {
      severity: 'error',
      stage,
      message: message.replace(/^\d+:\d+: /, ''),
      file: origin?.file ?? entryFile,
      line: origin?.line ?? Math.max(1, err.line),
      column: Math.max(1, err.column),
    };
  }
  return { severity: 'error', stage, message, file: entryFile, line: 1, column: 1 };
}
