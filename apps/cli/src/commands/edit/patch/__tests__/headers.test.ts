/**
 * Header patches (menu item labels, LINE names) and the usage
 * analysis, on a script compiled here: no BMW file needed.
 */

import { describe, it, expect } from 'vitest';
import { compile } from '@emdzej/inpax-compiler-core';
import { parseIpo } from '@emdzej/inpax-parser';
import { walkIpo } from '../../lib/walker.js';
import { applyPatches } from '../apply.js';
import { initPatch } from '../init.js';
import { analyseUsage } from '../usage.js';

const SRC = `
string sgbd = "TESTSG";

show(in: string label)
{
  ftextout(label, 3, 0, 0, 0);
}

pick(out: string r)
{
  r = "Gewählt";
  ftextout(r, 4, 0, 0, 0);
}

MENU m_main()
{
  INIT {
    setmenutitle("Hauptmenü");
  }
  ITEM( 1, "Fehler")  { setscreen(s_main, TRUE); }
  ITEM( 2, "Steuern") { setscreen(s_main, TRUE); }
  ITEM(10, "Ende")    { exit(); }
}

SCREEN s_main()
{
  ftextout("Fehlerspeicher", 1, 0, 1, 0);
  LINE("Spannung", "")
  {
    INPAapiJob(sgbd, "STATUS_LESEN", "", "");
    INPAapiResultText(wert, "STAT_WERT", 1, "");
    if (wert == "OKAY") ftextout("in Ordnung", 2, 0, 0, 0);
    show("Hilfe" + " anzeigen");
    pick(wahl);
    if (wahl == "x") ftextout("!", 5, 0, 0, 0);
  }
}

string wert = "";
string wahl = "";

inpainit()
{
  setmenu(m_main);
  setscreen(s_main, TRUE);
}

inpaexit()
{
}
`;

const ipo = compile(SRC);

describe('header strings', () => {
  it('the walker finds the menu item labels and LINE names', () => {
    const w = walkIpo(ipo);
    const items = (w.headers ?? []).filter((h) => h.kind === 'menu_item').map((h) => [h.parent, h.slot, h.value]);
    expect(items).toEqual([
      ['m_main', 1, 'Fehler'],
      ['m_main', 2, 'Steuern'],
      ['m_main', 10, 'Ende'],
    ]);
    const lines = (w.headers ?? []).filter((h) => h.kind === 'line').map((h) => [h.parent, h.slot, h.value]);
    expect(lines).toEqual([['s_main', 0, 'Spannung']]);
  });

  it('applies labels of a new length; the rest of the file is unchanged', () => {
    const walk = walkIpo(ipo);
    const init = initPatch(walk, { name: 'T.IPO', location: 'inpa', targetEncoding: 'cp1252', headers: true });
    const r = applyPatches(walk, {
      patches: [
        {
          ...init,
          patches: [],
          headers: [
            { kind: 'menu_item', parent: 'm_main', slot: 1, value: 'Fault memory' },
            { kind: 'menu_item', parent: 'm_main', slot: 10, value: 'E' },
            { kind: 'line', parent: 's_main', slot: 0, value: 'Battery voltage' },
          ],
        },
      ],
    });
    const before = parseIpo(ipo), after = parseIpo(r.bytes);
    const labels = [...after.menus.values()][0].items.map((i) => i.header.arg1);
    expect(labels).toEqual(['Fault memory', 'Steuern', 'E']);
    expect([...after.screens.values()][0].lines[0].header.arg1).toBe('Battery voltage');
    // same code, same constants
    const code = (f: typeof before) =>
      [...f.functions.values()].map((fn) => fn.instructions.map((i) => [i.opcode, i.operand1, i.operand2]));
    expect(code(after)).toEqual(code(before));
    expect(after.constants.values).toEqual(before.constants.values);
    expect(r.bytes.length).toBe(ipo.length + ('Fault memory'.length - 6) + (1 - 4) + ('Battery voltage'.length - 8));
  });

  it('no header entries: the bytes come back as they were', () => {
    const walk = walkIpo(ipo);
    const init = initPatch(walk, { name: 'T.IPO', location: 'inpa', targetEncoding: 'cp1252' });
    expect(Buffer.from(applyPatches(walk, { patches: [init] }).bytes)).toEqual(Buffer.from(ipo));
  });

  it('refuses a label that is missing, or not cp1252', () => {
    const walk = walkIpo(ipo);
    const init = initPatch(walk, { name: 'T.IPO', location: 'inpa', targetEncoding: 'cp1252' });
    const bad = (h: { kind: 'menu_item' | 'line'; parent: string; slot: number; value: string }) => () =>
      applyPatches(walk, { patches: [{ ...init, patches: [], headers: [h] }] });
    expect(bad({ kind: 'menu_item', parent: 'm_main', slot: 7, value: 'x' })).toThrow(/no menu_item m_main 7/);
    expect(bad({ kind: 'menu_item', parent: 'm_main', slot: 1, value: 'Błędy' })).toThrow(/cannot be encoded/);
    expect(bad({ kind: 'line', parent: 's_main', slot: 0, value: 'a\nb' })).toThrow(/line break/);
  });
});

describe('usage', () => {
  const u = analyseUsage(parseIpo(ipo));
  const kind = (s: string) => {
    const i = parseIpo(ipo).constants.values.findIndex((c) => c.value === s);
    return u.get(i)?.kind;
  };
  it('tells on-screen text from EDIABAS names and compared values', () => {
    expect(kind('Hauptmenü')).toBe('ui');
    expect(kind('Fehlerspeicher')).toBe('ui');
    expect(kind('in Ordnung')).toBe('ui');
    expect(kind('STATUS_LESEN')).toBe('api');
    expect(kind('STAT_WERT')).toBe('api');
    expect(kind('OKAY')).toBe('api'); // compared
    expect(kind('TESTSG')).toBe('api'); // a global passed to INPAapiJob
  });
  it("a string written into an out parameter and compared by the caller is api", () => {
    expect(kind('Gewählt')).toBe('api');
  });
  it("follows concatenation into a user function's parameter", () => {
    expect(kind('Hilfe')).toBe('ui');
    expect(kind(' anzeigen')).toBe('ui');
  });
});
