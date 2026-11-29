/**
 * Browser entry point — the pure compiler with no Node imports. Pass a
 * `fileReader` (and optionally `listDir`) for `#include`s; hosts with
 * async storage pre-load the include closure via `collectIncludes`.
 */
export * from './core.js';
