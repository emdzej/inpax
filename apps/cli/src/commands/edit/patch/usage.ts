/**
 * Where an IPO's string constants end up, for translators: which
 * system call (and argument) each reaches, so a UI label can be told
 * from an EDIABAS job name, a result key or a compared value.
 *
 * An abstract run of every code block (functions, screens, lines,
 * controls, menus, items, state machines) over the VM's stack: a
 * value is the set of constants (and variables) it was built from.
 * Followed through string concatenation (ALU ADD), assignments
 * (PUSHR target + MOVE), user-function parameters (the callee's
 * local[i]) and the string helpers that write into their first,
 * by-reference argument (strcat, midstr, …). Variables pass on what
 * their values reach, to a fixpoint. Comparisons (EQ, NE, LT, …) are
 * a sink of their own: a string compared against a result must keep
 * its bytes.
 *
 * The kinds:
 *   ui     reaches only text the user sees (ftextout, messagebox, setitem, …)
 *   api    reaches anything else: EDIABAS (jobs, results, SGBDs), a
 *          comparison, a file path, a DLL — must stay byte-exact
 *   fixed  would be ui, but is a format ("4.2"), digits or symbols
 *   none   reaches no call we can follow (unused, or a path we don't model)
 *
 * Conservative by design: one api use makes the constant api.
 */

import { AluOp, CallTarget, Opcode, Scope, SystemFunctionMap, ValueType } from '@emdzej/inpax-core';
import type { FunctionBlock, IpoFile } from '@emdzej/inpax-core';

export type UsageKind = 'ui' | 'api' | 'fixed' | 'none';

export interface ConstUsage {
  index: number;
  kind: UsageKind;
  /** `name#arg` per call reached, `cmp` for a comparison, sorted. */
  sinks: string[];
  /** The blocks that load it (`function x`, `screen s_main line 0`, `menu m_main item 3`, …). */
  blocks: string[];
}

/** Calls whose string arguments are all text the user sees. */
const UI_ALL = new Set([
  'ftextout', 'text', 'textout', 'messagebox', 'setmenutitle', 'settitle', 'setitem', 'userboxftextout',
  'infobox', 'digitalout', 'analogout', 'multianalogout', 'inputtext', 'inputint', 'inputdigital', 'inputhex',
  'inputstate', 'printscreen', 'userboxsettext', 'setstatus', 'helptext',
]);
/** Calls with text in some arguments only (a file path or mode in the others). */
const UI_ARGS: Record<string, readonly number[]> = { userboxopen: [5, 6, 7], filewrite: [1], viewopen: [1] };
/** String helpers: [the by-reference output argument, the inputs copied into it]. null: no text flows on. */
const STR_FN: Record<string, readonly [number, readonly number[]] | null> = {
  strcat: [0, [0, 1]],
  midstr: [0, [1]],
  inttostring: null,
  realtostring: null,
  stringtoint: null,
  strlen: null,
};
const FORMAT = /^[\s\d.%+\-#lfdxXsS]*$/;
const COMPARE = new Set<number>([AluOp.EQ, AluOp.NE, AluOp.LT, AluOp.GT, AluOp.LE, AluOp.GE]);

type Var = string; // "g:3" / "l:<function>:2"
type Sink = string; // "ftextout#0" / "cmp" / "dll#1"
interface Item {
  c: Set<number>;
  v: Set<Var>;
  ref?: Var;
}

const union = <T>(a: Set<T>, b: Set<T>): Set<T> => new Set([...a, ...b]);

export function analyseUsage(ipo: IpoFile): Map<number, ConstUsage> {
  const direct = new Map<number, Set<Sink>>();
  const toVar = new Map<number, Set<Var>>();
  const varSinks = new Map<Var, Set<Sink>>();
  const varToVar = new Map<Var, Set<Var>>();
  const where = new Map<number, Set<string>>();
  const add = <K, V>(m: Map<K, Set<V>>, k: K, v: V): void => {
    const s = m.get(k);
    if (s) s.add(v);
    else m.set(k, new Set([v]));
  };
  const isString = (i: number): boolean => ipo.constants.values[i]?.type === ValueType.String;
  const fnName = (id: number): string => ipo.functions.get(id)?.header.name ?? `func_${id}`;

  const run = (block: FunctionBlock | undefined, label: string, owner: string): void => {
    if (!block) return;
    const varOf = (scope: number, index: number): Var | undefined =>
      scope === Scope.Global ? `g:${index}` : scope === Scope.Local ? `l:${owner}:${index}` : undefined;
    let frames: Item[][] = [[]];
    const top = (): Item[] => frames[frames.length - 1];
    for (const ins of block.instructions) {
      switch (ins.opcode) {
        case Opcode.FRAME:
          frames.push([]);
          break;
        case Opcode.LOAD:
        case Opcode.PUSHIMM: {
          const it: Item = { c: new Set(), v: new Set() };
          if (ins.opcode === Opcode.LOAD && ins.operand1 === Scope.Const && isString(ins.operand2)) {
            it.c.add(ins.operand2);
            add(where, ins.operand2, label);
          }
          const v = ins.opcode === Opcode.LOAD ? varOf(ins.operand1, ins.operand2) : undefined;
          if (v) it.v.add(v);
          top().push(it);
          break;
        }
        case Opcode.PUSHREF:
        case Opcode.PUSHR:
        case Opcode.PUSHREFSTORE:
        case Opcode.LOADINOUTREF:
          top().push({ c: new Set(), v: new Set(), ref: varOf(ins.operand1, ins.operand2) });
          break;
        case Opcode.ALU: {
          if (ins.operand1 === AluOp.NOT || ins.operand1 === AluOp.NEG) break;
          const t = top();
          if (t.length < 2) break;
          const y = t.pop()!;
          const x = t.pop()!;
          if (COMPARE.has(ins.operand1)) {
            for (const c of union(x.c, y.c)) add(direct, c, 'cmp');
            for (const v of union(x.v, y.v)) add(varSinks, v, 'cmp');
            t.push({ c: new Set(), v: new Set() });
          } else t.push({ c: union(x.c, y.c), v: union(x.v, y.v) });
          break;
        }
        case Opcode.MOVE: {
          const t = top();
          if (t.length >= 2 && t[t.length - 1].ref) {
            const target = t.pop()!.ref!;
            const val = t.pop()!;
            for (const c of val.c) add(toVar, c, target);
            for (const v of val.v) add(varToVar, v, target);
          } else t.pop();
          break;
        }
        case Opcode.CALL:
        case Opcode.CALLE: {
          const args = frames.length > 1 ? frames.pop()! : frames[0].splice(0);
          const user = ins.opcode === Opcode.CALL && ins.operand1 === CallTarget.UserFunction;
          const name =
            ins.opcode === Opcode.CALLE
              ? 'dll'
              : user
                ? fnName(ins.operand2)
                : (SystemFunctionMap.get(ins.operand2)?.name ?? `sys_${ins.operand2.toString(16)}`);
          args.forEach((it, i) => {
            const vars = new Set(it.v);
            if (it.ref) vars.add(it.ref);
            if (user) {
              const dst = `l:${name}:${i}`;
              for (const c of it.c) add(toVar, c, dst);
              for (const v of vars) add(varToVar, v, dst);
              // a by-reference argument is an out parameter too: what the
              // callee writes into it reaches whatever the caller does with it
              if (it.ref) add(varToVar, dst, it.ref);
              return;
            }
            if (name in STR_FN) {
              const spec = STR_FN[name];
              const out = spec ? args[spec[0]]?.ref : undefined;
              if (spec && out && spec[1].includes(i)) {
                for (const c of it.c) add(toVar, c, out);
                for (const v of it.v) add(varToVar, v, out);
              }
              return;
            }
            const sink = `${name}#${i}`;
            for (const c of it.c) add(direct, c, sink);
            for (const v of vars) add(varSinks, v, sink);
          });
          break;
        }
        case Opcode.JMPZ:
          top().pop();
          break;
        case Opcode.RET:
        case Opcode.JMP:
          frames = [[]];
          break;
        default:
          break;
      }
    }
  };

  for (const f of ipo.functions.values()) run(f, `function ${f.header.name}`, f.header.name);
  for (const s of ipo.screens.values()) {
    const n = s.header.name;
    run(s.allocFunc, `screen ${n}`, n);
    run(s.initFunc, `screen ${n}`, n);
    s.lines.forEach((l, li) => {
      run(l.func, `screen ${n} line ${li}`, n);
      l.controls.forEach((c, ci) => run(c.func, `screen ${n} line ${li} control ${ci}`, n));
    });
  }
  for (const m of ipo.menus.values()) {
    const n = m.header.name;
    run(m.func, `menu ${n}`, n);
    m.items.forEach((it) => run(it.func, `menu ${n} item ${it.header.flags}`, n));
  }
  for (const sm of ipo.stateMachines.values()) {
    const n = sm.header.name;
    run(sm.func, `statemachine ${n}`, n);
    sm.states.forEach((st, si) => run(st.func, `statemachine ${n} state ${si}`, n));
  }

  // what a variable's value reaches, through the variables it's copied into
  for (let changed = true; changed; ) {
    changed = false;
    for (const [v, outs] of varToVar) {
      const mine = varSinks.get(v) ?? new Set<Sink>();
      const before = mine.size;
      for (const o of outs) for (const s of varSinks.get(o) ?? []) mine.add(s);
      if (mine.size !== before) {
        varSinks.set(v, mine);
        changed = true;
      }
    }
  }

  const result = new Map<number, ConstUsage>();
  ipo.constants.values.forEach((cv, index) => {
    if (cv.type !== ValueType.String) return;
    const sinks = new Set(direct.get(index) ?? []);
    for (const v of toVar.get(index) ?? []) for (const s of varSinks.get(v) ?? []) sinks.add(s);
    const ui = [...sinks].filter(isUi);
    let kind: UsageKind = sinks.size === 0 ? 'none' : ui.length === sinks.size ? 'ui' : 'api';
    const value = String(cv.value);
    if (kind === 'ui' && (FORMAT.test(value) || !/\p{L}{2}/u.test(value))) kind = 'fixed';
    result.set(index, { index, kind, sinks: [...sinks].sort(), blocks: [...(where.get(index) ?? [])].sort() });
  });
  return result;
}

function isUi(sink: Sink): boolean {
  if (sink === 'cmp') return false;
  const [name, arg] = sink.split('#');
  return UI_ALL.has(name) || (UI_ARGS[name]?.includes(Number(arg)) ?? false);
}

/** A one-line note for a patch entry: the kind, the calls, the first blocks. */
export function usageNote(u: ConstUsage | undefined): string {
  if (!u) return 'usage: none';
  const blocks = u.blocks.slice(0, 3).join('; ') + (u.blocks.length > 3 ? `; +${u.blocks.length - 3}` : '');
  return `usage: ${u.kind}${u.sinks.length ? ` — ${u.sinks.join(', ')}` : ''}${blocks ? ` — in ${blocks}` : ''}`;
}
