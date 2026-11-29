import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Opcode, TypeMarker, ValueType } from '@emdzej/inpax-core';
import { parseIpo } from '@emdzej/inpax-parser';
import {
  collectIncludes,
  compileSource,
  findSystemFunction,
  getTarget,
} from '../browser.js';

/** Minimal CABI.H stand-in: the slots these tests call. */
const CABI_H = `
extern settimer( in: int timernum, in: int timeval );
extern exit( );
extern CDHapiEnd( );
extern CDHSetReturnVal( in: int Wert );
extern CDHGetCabdPar( in: string Bezeichner, out: string Wert, out: int RetVal );
int COAPI_ERROR = 1000;
`;

const NCS_SOURCE = `#include "cabi.h"

TestCDHFehler(in: int FStatus)
{
  if (FStatus != 0)
  {
    CDHSetReturnVal(FStatus);
    exit();
  }
}

cabimain()
{
  string JobName;
  int Status = 0;
  real Ratio;
  CDHGetCabdPar("JOBNAME", JobName, Status);
  TestCDHFehler(Status);
}

cabiexit()
{
  CDHapiEnd();
}
`;

const vfs = (files: Record<string, string>) => ({
  fileReader: (p: string) => files[p],
  listDir: (dir: string) =>
    Object.keys(files)
      .filter((p) => p.slice(0, p.lastIndexOf('/')) === dir)
      .map((p) => p.slice(p.lastIndexOf('/') + 1)),
});

function ncsCompile(source = NCS_SOURCE) {
  return compileSource(source, {
    filePath: '/work/A_TEST.ips',
    includePaths: ['/ncs/SGDAT'],
    target: 'ncs',
    ...vfs({ '/ncs/SGDAT/CABI.H': CABI_H }),
  });
}

/** Raw instruction words of the function block named `name`, straight from the file. */
function rawFunction(bytes: Uint8Array, name: string): number[][] {
  const ipo = parseIpo(bytes);
  const fn = [...ipo.functions.values()].find((f) => f.header.name === name);
  if (!fn) throw new Error(`no function ${name}`);
  return fn.instructions.map((i) => [i.raw & 0xff, (i.raw >>> 8) & 0xff, i.raw >>> 16]);
}

describe('target profiles', () => {
  it('INPA and NCS number system functions differently', () => {
    expect(findSystemFunction(getTarget('inpa'), 'settimer')?.id).toBe(0x09);
    expect(findSystemFunction(getTarget('ncs'), 'settimer')?.id).toBe(0x00);
    expect(findSystemFunction(getTarget('ncs'), 'CDHapiJob')?.id).toBe(0x0d);
    expect(findSystemFunction(getTarget('ncs'), 'setscreen')).toBeUndefined();
  });

  it('carries help text and parsed params', () => {
    const fn = findSystemFunction(getTarget('inpa'), 'testtimer');
    expect(fn?.params).toEqual([
      { direction: 'in', type: 'int', name: 'timernum' },
      { direction: 'out', type: 'bool', name: 'expiredflag' },
    ]);
    expect(fn?.description).toMatch(/timer/i);
    expect(findSystemFunction(getTarget('ncs'), 'CDHapiJob')?.description).toBeTruthy();
  });
});

describe('NCS target (IPO v1)', () => {
  it('writes a v1.2 header, cabimain/cabiexit at IDs 2/3', () => {
    const r = ncsCompile();
    expect(r.diagnostics).toEqual([]);
    const bytes = r.bytes!;
    expect([bytes[0], bytes[1]]).toEqual([0x01, 0x02]);
    const ipo = parseIpo(bytes);
    expect(ipo.functions.get(2)?.header.name).toBe('cabimain');
    expect(ipo.functions.get(3)?.header.name).toBe('cabiexit');
  });

  it('encodes v1 opcodes, CABI slot IDs and type markers (matches NCSEXPER A_ACC.ipo)', () => {
    const bytes = ncsCompile().bytes!;
    // TestCDHFehler, byte-for-byte as in A_ACC.ipo apart from const indices.
    const t = rawFunction(bytes, 'TestCDHFehler');
    expect(t.map(([op]) => op)).toEqual([
      0x01, 0x01, 0x09, 0x05, 0x0b, // LOAD, LOAD, ALU, MOVE, JMPZ
      0x0e, 0x01, 0x0c, // FRAME (v1 0x0E), LOAD, CALL
      0x0e, 0x0c, // FRAME, CALL
      0x0d, // RET (v1 0x0D)
    ]);
    expect(t[7]).toEqual([0x0c, 0x81, 0x2b]); // CDHSetReturnVal = CABI slot 0x2B
    expect(t[9]).toEqual([0x0c, 0x81, 0x02]); // exit = CABI slot 0x02

    const main = rawFunction(bytes, 'cabimain');
    expect(main[0]).toEqual([0x08, 0x53, 0]); // ALLOC STRING (v1 marker 0x53)
    expect(main[1][0]).toBe(0x01); // int Status = 0 → LOAD const, no ALLOC
    expect(main[2]).toEqual([0x08, 0x52, 0]); // ALLOC REAL (v1 marker 0x52)
    // CDHGetCabdPar("JOBNAME", JobName, Status): out args by ref
    expect(main.slice(3, 8).map(([op, o1, o2]) => [op, o1, o2])).toEqual([
      [0x0e, 0, 0],
      [0x01, 0x01, main[4][2]],
      [0x02, 0x02, 0],
      [0x02, 0x02, 1],
      [0x0c, 0x81, 0x2f],
    ]);
  });

  it('round-trips through the parser to canonical v5 values', () => {
    const ipo = parseIpo(ncsCompile().bytes!);
    const main = [...ipo.functions.values()].find((f) => f.header.name === 'cabimain')!;
    expect(main.instructions[0].opcode).toBe(Opcode.ALLOC);
    expect(main.instructions[0].operand1).toBe(TypeMarker.String);
    expect(main.instructions[2].operand1).toBe(TypeMarker.Real);
    expect(main.instructions[3].opcode).toBe(Opcode.FRAME);
    expect(ipo.globals.types.slice(0, 2)).toEqual([ValueType.Void, ValueType.Int]);
    const values = ipo.constants.values.map((e) => e.value);
    expect(values).toContain('JOBNAME');
    expect(values).toContain(1000);
  });

  it.each([
    ['byte', 'int x;\ncabimain() { byte b; }\ncabiexit() {}', /type 'byte' not supported/],
    ['SCREEN', 'cabimain() {}\ncabiexit() {}\nSCREEN s() { }', /SCREEN not supported/],
    ['INPA-only function', 'cabimain() { setscreen(1, TRUE); }\ncabiexit() {}', /unknown function 'setscreen'/],
    ['INPA entry points', 'inpainit() {}\ninpaexit() {}', /missing required function 'cabimain'/],
  ])('rejects %s', (_label, source, message) => {
    const r = ncsCompile(source);
    expect(r.bytes).toBeUndefined();
    expect(r.diagnostics[0].message).toMatch(message);
  });
});

describe('compileSource diagnostics', () => {
  it('maps an error inside an include back to the header file and line', () => {
    const r = compileSource('#include "lib.h"\ninpainit() {}\ninpaexit() {}\n', {
      filePath: '/w/main.ips',
      ...vfs({ '/w/lib.h': 'int a;\nint b\nint c;\n' }),
    });
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({ file: '/w/lib.h', line: 3, severity: 'error' });
    expect(r.diagnostics[0].message).not.toMatch(/^\d+:\d+:/);
  });

  it('maps an error in the entry file past an include', () => {
    const r = compileSource('#include "lib.h"\ninpainit()\n{\n  nosuch();\n}\ninpaexit() {}\n', {
      filePath: '/w/main.ips',
      ...vfs({ '/w/lib.h': 'int a;\nint b;\n' }),
    });
    expect(r.diagnostics[0]).toMatchObject({ file: '/w/main.ips', line: 4, column: 3 });
  });

  it('reports a missing include at the #include line', () => {
    const r = compileSource('int x;\n#include "nope.h"\n', { filePath: '/w/main.ips' });
    expect(r.diagnostics[0]).toMatchObject({ stage: 'preprocess', file: '/w/main.ips', line: 2 });
  });

  it('pins a missing entry point to the entry file', () => {
    const r = compileSource('#include "lib.h"\ninpaexit() {}\n', {
      filePath: '/w/main.ips',
      ...vfs({ '/w/lib.h': 'int a;\n' }),
    });
    expect(r.diagnostics[0]).toMatchObject({ file: '/w/main.ips', line: 1 });
  });
});

describe('collectIncludes', () => {
  it('loads the include closure asynchronously with the case-insensitive fallback', async () => {
    const disk: Record<string, string> = {
      '/sg/inpa.h': '#include "BMW_STD.H"\nint fromInpa;\n',
      '/sg/bmw_std.h': 'int fromStd;\n',
      '/sg/unused.h': 'int unused;\n',
    };
    const reads: string[] = [];
    const collected = await collectIncludes('#include "INPA.H"\ninpainit() {}\ninpaexit() {}\n', {
      filePath: '/w/main.ips',
      includePaths: ['/sg'],
      files: {
        readFile: async (p) => {
          reads.push(p);
          return disk[p];
        },
        listDir: async (dir) =>
          Object.keys(disk)
            .filter((p) => p.startsWith(dir + '/'))
            .map((p) => p.slice(dir.length + 1)),
      },
    });
    expect([...collected.files.keys()].sort()).toEqual(['/sg/bmw_std.h', '/sg/inpa.h']);
    expect(reads).not.toContain('/sg/unused.h');

    const r = compileSource('#include "INPA.H"\ninpainit() {}\ninpaexit() {}\n', {
      filePath: '/w/main.ips',
      includePaths: ['/sg'],
      fileReader: collected.fileReader,
      listDir: collected.listDir,
    });
    expect(r.diagnostics).toEqual([]);
    expect(r.includes).toEqual(['/sg/inpa.h', '/sg/bmw_std.h']);
  });
});

describe('browser entry', () => {
  it('has no Node built-in imports in its module graph', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..');
    const seen = new Set<string>();
    const visit = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/from ['"]node:|from ['"](fs|path|iconv-lite)['"]/);
      for (const m of text.matchAll(/from ['"](\.{1,2}\/[^'"]+)\.js['"]/g)) {
        visit(join(dirname(file), `${m[1]}.ts`));
      }
    };
    visit(join(src, 'browser.ts'));
    expect(seen.size).toBeGreaterThan(10);
  });
});
