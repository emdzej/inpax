/**
 * Editor intelligence for IPS: completion, hover help and a signature
 * hint for the argument under the cursor. Target-aware — INPA (INPA.H)
 * and NCS (CABI.H) expose different system functions with different
 * slot IDs — and symbol-aware: functions, globals, imports, screens,
 * menus and state machines come from the last program the compiler
 * parsed (so declarations pulled in via `#include` are included);
 * locals and parameters come from scanning the enclosing function.
 */
import {
  autocompletion,
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { EditorState, StateField, type Extension } from "@codemirror/state";
import { EditorView, hoverTooltip, showTooltip, type Tooltip } from "@codemirror/view";
import {
  findSystemFunction,
  type Program,
  type SystemFunctionSpec,
  type TargetProfile,
} from "@emdzej/inpax-compiler-core/browser";

export interface IntelSource {
  target: () => TargetProfile;
  /** Most recent successfully parsed program (may be stale while typing). */
  program: () => Program | undefined;
}

interface Sig {
  name: string;
  kind: "system" | "user" | "import";
  params: { direction: string; type: string; name: string }[];
  description?: string;
  usage?: string;
  slot?: number;
}

function sysSig(f: SystemFunctionSpec): Sig {
  return {
    name: f.name,
    kind: "system",
    params: f.params.map((p) => ({ ...p })),
    description: f.description,
    usage: f.usage,
    slot: f.id,
  };
}

/** Signature for `name` — user function, import, then system function. */
function lookupSig(src: IntelSource, name: string): Sig | undefined {
  const program = src.program();
  const fn = program?.functions.find((f) => f.name === name);
  if (fn) {
    return {
      name: fn.name,
      kind: "user",
      params: fn.params.map((p) => ({ direction: p.direction, type: p.type.name, name: p.name })),
    };
  }
  const imp = program?.imports.find((i) => i.alias === name);
  if (imp) {
    return {
      name: imp.alias,
      kind: "import",
      params: imp.params.map((p) => ({ direction: p.direction, type: p.type.name, name: p.name })),
      description: `${imp.dll}::${imp.symbol}`,
    };
  }
  const sys = findSystemFunction(src.target(), name);
  return sys ? sysSig(sys) : undefined;
}

function signatureText(sig: Sig, active = -1): (string | { bold: string })[] {
  const parts: (string | { bold: string })[] = [`${sig.name}(`];
  sig.params.forEach((p, i) => {
    if (i > 0) parts.push(", ");
    const text = `${p.direction}: ${p.type} ${p.name}`;
    parts.push(i === active ? { bold: text } : text);
  });
  parts.push(")");
  return parts;
}

function renderSig(sig: Sig, target: TargetProfile, active = -1): HTMLElement {
  const root = document.createElement("div");
  root.className = "cm-ips-help";
  const head = document.createElement("div");
  head.className = "cm-ips-help-sig";
  for (const part of signatureText(sig, active)) {
    if (typeof part === "string") head.append(part);
    else {
      const b = document.createElement("strong");
      b.textContent = part.bold;
      head.append(b);
    }
  }
  root.append(head);
  const meta = document.createElement("div");
  meta.className = "cm-ips-help-meta";
  meta.textContent =
    sig.kind === "system"
      ? `${target.label} system function · slot 0x${sig.slot!.toString(16).toUpperCase().padStart(2, "0")}`
      : sig.kind === "import"
        ? "external import"
        : "user function";
  root.append(meta);
  if (sig.description) {
    const d = document.createElement("div");
    d.className = "cm-ips-help-doc";
    d.textContent = sig.description;
    root.append(d);
  }
  if (sig.usage && sig.usage.replace(/\s/g, "") !== signatureText(sig).join("").replace(/\s/g, "")) {
    const u = document.createElement("div");
    u.className = "cm-ips-help-usage";
    u.textContent = `Doc: ${sig.usage}`;
    root.append(u);
  }
  return root;
}

// ── Locals / params of the enclosing function ─────────────────────────

const FN_HEADER = /^([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(\{.*)?$/;
const LOCAL_DECL = /^\s*(bool|byte|int|long|real|string)\s+([A-Za-z_]\w*)/;

function enclosingLocals(state: EditorState, pos: number): Completion[] {
  const doc = state.doc;
  const here = doc.lineAt(pos).number;
  let header = 0;
  for (let n = here; n >= 1; n--) {
    const text = doc.line(n).text;
    if (FN_HEADER.test(text)) {
      header = n;
      break;
    }
    if (n < here && /^\}/.test(text)) return [];
  }
  if (!header) return [];
  const out: Completion[] = [];
  const params = doc.line(header).text.match(FN_HEADER)![2];
  for (const p of params.split(",")) {
    const m = p.trim().match(/^(inout|out|in|returns)\s*:\s*(\w+)\s+(\w+)/);
    if (m) out.push({ label: m[3], type: "variable", detail: `${m[1]}: ${m[2]}`, boost: 3 });
  }
  for (let n = header + 1; n <= here; n++) {
    const m = doc.line(n).text.match(LOCAL_DECL);
    if (m) out.push({ label: m[2], type: "variable", detail: `local ${m[1]}`, boost: 3 });
  }
  return out;
}

// ── Completion ────────────────────────────────────────────────────────

const KEYWORD_COMPLETIONS: Completion[] = [
  ...["bool", "byte", "int", "long", "real", "string"].map((label) => ({ label, type: "type" })),
  ...["in", "out", "inout", "TRUE", "FALSE", "import", "import32", "extern"].map((label) => ({
    label,
    type: "keyword",
  })),
  snippetCompletion("if (${condition})\n{\n\t${}\n}", { label: "if", type: "keyword", detail: "block" }),
  snippetCompletion("if (${condition})\n{\n\t${}\n}\nelse\n{\n\t\n}", { label: "ifelse", type: "keyword", detail: "if / else" }),
  snippetCompletion("while (${condition})\n{\n\t${}\n}", { label: "while", type: "keyword", detail: "block" }),
  snippetCompletion('#include "${inpa.h}"', { label: "#include", type: "keyword" }),
];

const INPA_BLOCK_COMPLETIONS: Completion[] = [
  snippetCompletion("SCREEN ${s_main}()\n{\n\tLINE(\"${label}\", \"\")\n\t{\n\t\t${}\n\t}\n}", {
    label: "SCREEN",
    type: "keyword",
    detail: "screen block",
  }),
  snippetCompletion('LINE("${label}", "")\n{\n\t${}\n}', { label: "LINE", type: "keyword", detail: "screen line" }),
  snippetCompletion("MENU ${m_main}()\n{\n\tINIT\n\t{\n\t\tsetmenutitle(\"${title}\");\n\t}\n\tITEM(10, \"Exit\")\n\t{\n\t\texit();\n\t}\n}", {
    label: "MENU",
    type: "keyword",
    detail: "menu block",
  }),
  snippetCompletion('ITEM(${1}, "${label}")\n{\n\t${}\n}', { label: "ITEM", type: "keyword", detail: "F-key item" }),
  snippetCompletion("INIT\n{\n\t${}\n}", { label: "INIT", type: "keyword" }),
  snippetCompletion("STATEMACHINE ${sm_main}()\n{\n\tINIT\n\t{\n\t\tsetstate(${first});\n\t}\n\t${first}\n\t{\n\t\t\n\t}\n}", {
    label: "STATEMACHINE",
    type: "keyword",
    detail: "state machine",
  }),
];

function entryPointCompletions(target: TargetProfile): Completion[] {
  return [
    snippetCompletion(`${target.initName}()\n{\n\t\${}\n}`, { label: target.initName, type: "function", detail: "entry point" }),
    snippetCompletion(`${target.exitName}()\n{\n\t\${}\n}`, { label: target.exitName, type: "function", detail: "exit point" }),
  ];
}

function callSnippet(sig: Sig): Completion {
  const args = sig.params.map((p) => `\${${p.name}}`).join(", ");
  return snippetCompletion(`${sig.name}(${args})`, {
    label: sig.name,
    type: sig.kind === "system" ? "function" : sig.kind === "import" ? "interface" : "method",
    detail: signatureText(sig).join("").slice(sig.name.length),
    info: () => renderSig(sig, currentTarget),
    boost: sig.kind === "system" ? 0 : 2,
  });
}

// `info` renders lazily; the target in force when the list opened.
let currentTarget: TargetProfile;

function completionSource(src: IntelSource) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const word = ctx.matchBefore(/#?[A-Za-z_]\w*/);
    if (!word || (word.from === word.to && !ctx.explicit)) return null;
    // No completion inside strings or comments.
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    if ((before.match(/"/g)?.length ?? 0) % 2 === 1 || before.includes("//")) return null;

    const target = src.target();
    currentTarget = target;
    const program = src.program();
    const options: Completion[] = [...KEYWORD_COMPLETIONS, ...entryPointCompletions(target)];
    if (target.features.screens) options.push(...INPA_BLOCK_COMPLETIONS);
    options.push(...target.systemFunctions.map((f) => callSnippet(sysSig(f))));
    if (program) {
      for (const f of program.functions) {
        const sig = lookupSig(src, f.name);
        if (sig) options.push(callSnippet(sig));
      }
      for (const i of program.imports) {
        const sig = lookupSig(src, i.alias);
        if (sig) options.push(callSnippet(sig));
      }
      for (const g of program.globals) {
        options.push({ label: g.name, type: "variable", detail: `global ${g.type.name}`, boost: 1 });
      }
      for (const s of program.screens) options.push({ label: s.name, type: "class", detail: "SCREEN" });
      for (const m of program.menus) options.push({ label: m.name, type: "class", detail: "MENU" });
      for (const sm of program.stateMachines) {
        options.push({ label: sm.name, type: "class", detail: "STATEMACHINE" });
        for (const st of sm.states) options.push({ label: st.name, type: "enum", detail: `state of ${sm.name}` });
      }
    }
    options.push(...enclosingLocals(ctx.state, ctx.pos));

    // De-duplicate by label, first wins (locals/user before system).
    const seen = new Set<string>();
    const unique = options
      .sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0))
      .filter((o) => (seen.has(o.label) ? false : (seen.add(o.label), true)));
    return { from: word.from, options: unique, validFor: /^#?\w*$/ };
  };
}

// ── Hover ─────────────────────────────────────────────────────────────

function hoverSource(src: IntelSource) {
  return hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    const col = pos - line.from;
    let start = col;
    let end = col;
    while (start > 0 && /\w/.test(line.text[start - 1])) start--;
    while (end < line.text.length && /\w/.test(line.text[end])) end++;
    if (start === end) return null;
    const word = line.text.slice(start, end);
    const target = src.target();
    const sig = lookupSig(src, word);
    let dom: HTMLElement | undefined;
    if (sig) dom = renderSig(sig, target);
    else {
      const g = src.program()?.globals.find((x) => x.name === word);
      if (g) {
        dom = document.createElement("div");
        dom.className = "cm-ips-help";
        dom.textContent = `global ${g.type.name} ${g.name}`;
      }
    }
    if (!dom) return null;
    const el = dom;
    return { pos: line.from + start, end: line.from + end, above: true, create: () => ({ dom: el }) };
  });
}

// ── Signature hint while typing arguments ─────────────────────────────

/** Function name and active argument index if `pos` is inside a call's parens. */
function callContext(state: EditorState, pos: number): { name: string; arg: number } | null {
  const from = Math.max(0, pos - 600);
  const text = state.sliceDoc(from, pos);
  let depth = 0;
  let arg = 0;
  // quoteParity[i]: whether text[i] sits inside a string literal
  // (strings never span lines; INPA has no escapes).
  const quoteParity: boolean[] = [];
  for (let i = 0, q = false; i < text.length; i++) {
    if (text[i] === '"') q = !q;
    quoteParity[i] = q;
    if (text[i] === "\n") q = false;
  }
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i];
    if (quoteParity[i] && c !== '"') continue;
    if (c === ";" || c === "{" || c === "}") return null;
    if (c === ")") depth++;
    else if (c === "(") {
      if (depth === 0) {
        const m = text.slice(0, i).match(/([A-Za-z_]\w*)\s*$/);
        return m ? { name: m[1], arg } : null;
      }
      depth--;
    } else if (c === "," && depth === 0) arg++;
  }
  return null;
}

function signatureHint(src: IntelSource): Extension {
  const field = StateField.define<Tooltip | null>({
    create: () => null,
    update(_value, tr) {
      const sel = tr.state.selection.main;
      if (!sel.empty) return null;
      const call = callContext(tr.state, sel.head);
      if (!call) return null;
      const sig = lookupSig(src, call.name);
      if (!sig || sig.params.length === 0) return null;
      const target = src.target();
      return {
        pos: sel.head,
        above: true,
        strictSide: true,
        arrow: false,
        create: () => ({ dom: renderSig(sig, target, call.arg) }),
      };
    },
    provide: (f) => showTooltip.from(f),
  });
  return field;
}

export function ipsIntel(src: IntelSource): Extension {
  return [
    autocompletion({ override: [completionSource(src)], icons: true, activateOnTyping: true }),
    hoverSource(src),
    signatureHint(src),
    EditorView.baseTheme({
      ".cm-ips-help": { maxWidth: "36rem", padding: "6px 8px", fontSize: "12px", lineHeight: "1.45" },
      ".cm-ips-help-sig": { fontFamily: "var(--font-mono, ui-monospace, monospace)" },
      ".cm-ips-help-sig strong": { textDecoration: "underline" },
      ".cm-ips-help-meta": { opacity: "0.65", marginTop: "2px" },
      ".cm-ips-help-doc": { marginTop: "4px" },
      ".cm-ips-help-usage": { marginTop: "4px", opacity: "0.65", fontStyle: "italic" },
    }),
  ];
}
