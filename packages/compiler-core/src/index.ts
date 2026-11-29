/**
 * Node entry point. Everything in `core.ts`, plus `compile` /
 * `compileSource` defaults that read `#include`s from disk (decoded via
 * iconv-lite, cp1252 by default) with `node:path` semantics. Browser
 * hosts import `@emdzej/inpax-compiler-core/browser` instead.
 */
import { readFileSync, readdirSync } from 'node:fs';
import * as nodePath from 'node:path';
import {
  compile as compileCore,
  compileSource as compileSourceCore,
  type CompileOptions,
  type CompileResult,
} from './core.js';
import { DEFAULT_SOURCE_ENCODING, decodeBytes } from './encoding.js';

export * from './core.js';
export {
  DEFAULT_SOURCE_ENCODING,
  canonicalEncoding,
  decodeBytes,
  isEncodingSupported,
} from './encoding.js';

function withNodeDefaults(options: CompileOptions): CompileOptions {
  const encoding = options.encoding ?? DEFAULT_SOURCE_ENCODING;
  return {
    ...options,
    path: options.path ?? nodePath,
    // Read raw bytes and decode via iconv — `readFileSync(p, 'utf-8')`
    // silently corrupts every byte ≥ 0x80, which destroys German
    // umlauts in cp1252-encoded BMW headers.
    fileReader:
      options.fileReader ??
      ((abs) => {
        try {
          return decodeBytes(readFileSync(abs), encoding);
        } catch {
          return undefined;
        }
      }),
    listDir:
      options.listDir ??
      (options.fileReader
        ? undefined
        : (dir) => {
            try {
              return readdirSync(dir);
            } catch {
              return undefined;
            }
          }),
  };
}

export function compile(source: string, options: CompileOptions = {}): Uint8Array {
  return compileCore(source, withNodeDefaults(options));
}

export function compileSource(source: string, options: CompileOptions = {}): CompileResult {
  return compileSourceCore(source, withNodeDefaults(options));
}
