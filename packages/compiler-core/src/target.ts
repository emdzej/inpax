/**
 * Compile targets — which runtime the `.ipo` is for.
 *
 * - `inpa` — INPA (INPA.EXE), IPO format v5.0, system functions from
 *   INPA.H (`packages/core/src/types/system-functions.ts`), entry points
 *   `inpainit` / `inpaexit`.
 * - `ncs`  — NCS Expert (NCSEXPER.EXE's embedded CABI interpreter), IPO
 *   format v1.2, system functions from CABI.H (a different slot
 *   numbering: `settimer` is 0x00 here, 0x09 in INPA), entry points
 *   `cabimain` / `cabiexit`. **Experimental** — no CABI compiler or NCS
 *   source is available to compare against; the v1 encoding is the
 *   inverse of the parser's v1→v5 translation
 *   (`packages/parser/src/parser/ipo-parser.ts`) and the block layout
 *   matches NCSEXPER/SGDAT/A_*.ipo.
 *
 * Browser-safe: no Node imports.
 */
import {
  inpaSystemFunctionDocs,
  ncsSystemFunctions,
  systemFunctions,
} from '@emdzej/inpax-core';

export type CompileTarget = 'inpa' | 'ncs';

export type SystemParamDirection = 'in' | 'out' | 'inout';

export interface SystemFunctionParam {
  readonly direction: SystemParamDirection;
  /** Source type as written in the header (`int`, `string`, `SCREEN`, …). */
  readonly type: string;
  readonly name: string;
}

export interface SystemFunctionSpec {
  /** Slot ID — what `CALL 0x81 <id>` references. */
  readonly id: number;
  readonly name: string;
  /** Header-style parameter list, e.g. `(in: int timernum, out: bool expiredflag)`. */
  readonly signature: string;
  readonly params: readonly SystemFunctionParam[];
  /** Usage line from the vendor documentation (INPA only), when known. */
  readonly usage?: string;
  readonly description?: string;
  readonly category?: string;
}

export interface TargetProfile {
  readonly id: CompileTarget;
  readonly label: string;
  /** Header bytes `versionHi.versionLo`. */
  readonly ipoVersion: { readonly hi: number; readonly lo: number };
  /** Bytecode / type-byte vocabulary used by the writer. */
  readonly format: 'v5' | 'v1';
  /** The vendor header scripts include (`#include "inpa.h"`). */
  readonly header: string;
  /** Required entry point (function ID 2). */
  readonly initName: string;
  /** Required exit point (function ID 3). */
  readonly exitName: string;
  readonly systemFunctions: readonly SystemFunctionSpec[];
  /** Language features the target's IPO format can represent. */
  readonly features: {
    readonly byteType: boolean;
    readonly logicTables: boolean;
    readonly screens: boolean;
    readonly menus: boolean;
    readonly stateMachines: boolean;
  };
  readonly experimental: boolean;
}

/** Parse `(in: int a, out: string b)` into structured params. */
export function parseSignature(signature: string): SystemFunctionParam[] {
  const inner = signature.trim().replace(/^\(/, '').replace(/\)$/, '').trim();
  if (inner === '') return [];
  return inner.split(',').map((part) => {
    const m = part.trim().match(/^(inout|out|in)\s*:\s*(\S+)\s+(\S+)$/);
    if (!m) return { direction: 'in', type: '?', name: part.trim() };
    return { direction: m[1] as SystemParamDirection, type: m[2], name: m[3] };
  });
}

const INPA_FUNCTIONS: readonly SystemFunctionSpec[] = systemFunctions.map((f) => {
  const doc = inpaSystemFunctionDocs[f.name];
  return {
    id: f.id,
    name: f.name,
    signature: f.signature,
    params: parseSignature(f.signature),
    usage: doc?.usage,
    description: doc?.description,
  };
});

const NCS_FUNCTIONS: readonly SystemFunctionSpec[] = ncsSystemFunctions.map((f) => ({
  id: f.id,
  name: f.name,
  signature: f.signature,
  params: parseSignature(f.signature),
  description: f.description,
  category: f.category,
}));

export const TARGETS: Readonly<Record<CompileTarget, TargetProfile>> = {
  inpa: {
    id: 'inpa',
    label: 'INPA (IPO v5)',
    ipoVersion: { hi: 5, lo: 0 },
    format: 'v5',
    header: 'inpa.h',
    initName: 'inpainit',
    exitName: 'inpaexit',
    systemFunctions: INPA_FUNCTIONS,
    features: { byteType: true, logicTables: true, screens: true, menus: true, stateMachines: true },
    experimental: false,
  },
  ncs: {
    id: 'ncs',
    label: 'NCS Expert (IPO v1)',
    // NCSEXPER.EXE writes 01 02 (DAT_007a9b10); CABI.H V1.9 targets
    // "IPO-Format 1.2.0". Older A_*.ipo files carry 1.0 — same layout.
    ipoVersion: { hi: 1, lo: 2 },
    format: 'v1',
    header: 'cabi.h',
    initName: 'cabimain',
    exitName: 'cabiexit',
    systemFunctions: NCS_FUNCTIONS,
    // v1 has no BYTE type and no LOGTABLE opcode. CABI.H declares no
    // setscreen / setmenu / setstatemachine, so those blocks could
    // never be activated.
    features: { byteType: false, logicTables: false, screens: false, menus: false, stateMachines: false },
    experimental: true,
  },
};

export function getTarget(target: CompileTarget = 'inpa'): TargetProfile {
  return TARGETS[target];
}

const lookupCache = new Map<CompileTarget, Map<string, SystemFunctionSpec>>();

/** Case-insensitive system-function lookup (INPACOMP ignores case). */
export function findSystemFunction(
  target: TargetProfile,
  name: string,
): SystemFunctionSpec | undefined {
  let m = lookupCache.get(target.id);
  if (!m) {
    m = new Map(target.systemFunctions.map((f) => [f.name.toLowerCase(), f]));
    lookupCache.set(target.id, m);
  }
  return m.get(name.toLowerCase());
}
