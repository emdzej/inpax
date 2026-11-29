/**
 * IPS (INPA / CABI script) syntax highlighting for CodeMirror 6.
 *
 * A StreamLanguage tokenizer mirroring the compiler's lexer
 * (`packages/compiler-core/src/lexer`): `//` and `/* *\/` comments,
 * `"…"` strings with no escapes (INPACOMP keeps backslashes literal),
 * decimal / `0x` hex / real numbers, `#include` / `#pragma` lines, and
 * the keyword table from `KEYWORDS`. System functions are highlighted
 * per target — INPA.H and CABI.H declare different sets — so the
 * language is built per `TargetProfile` and swapped via a Compartment.
 */
import { StreamLanguage, type StreamParser } from "@codemirror/language";
import { KEYWORDS, type TargetProfile } from "@emdzej/inpax-compiler-core/browser";

type Kind = string;

const TYPE_KINDS = new Set<Kind>(["BOOL_T", "BYTE_T", "INT_T", "LONG_T", "REAL_T", "STRING_T", "STRUCTURE_T"]);
const BLOCK_KINDS = new Set<Kind>(["SCREEN", "MENU", "LINE", "ITEM", "INIT", "STATEMACHINE", "LOGTABLE", "CONTROL", "OTHER"]);
const DIRECTION_KINDS = new Set<Kind>(["IN", "OUT", "INOUT", "RETURNS"]);
const ATOM_KINDS = new Set<Kind>(["TRUE", "FALSE"]);
const OPERATOR_WORD_KINDS = new Set<Kind>(["AND_KW", "OR_KW", "NOT_KW"]);

interface IpsState {
  inBlockComment: boolean;
}

export function ipsLanguage(target: TargetProfile): StreamLanguage<IpsState> {
  const builtins = new Set(target.systemFunctions.map((f) => f.name.toLowerCase()));
  const entryPoints = new Set([target.initName.toLowerCase(), target.exitName.toLowerCase()]);

  const parser: StreamParser<IpsState> = {
    name: "ips",
    startState: () => ({ inBlockComment: false }),
    copyState: (s) => ({ ...s }),
    token(stream, state) {
      if (state.inBlockComment) {
        if (stream.skipTo("*/")) {
          stream.pos += 2;
          state.inBlockComment = false;
        } else {
          stream.skipToEnd();
        }
        return "blockComment";
      }
      if (stream.eatSpace()) return null;

      if (stream.sol() && stream.match(/^#\s*(include|pragma)\b/)) {
        return "processingInstruction";
      }
      if (stream.match("//")) {
        stream.skipToEnd();
        return "lineComment";
      }
      if (stream.match("/*")) {
        state.inBlockComment = true;
        if (stream.skipTo("*/")) {
          stream.pos += 2;
          state.inBlockComment = false;
        } else {
          stream.skipToEnd();
        }
        return "blockComment";
      }
      if (stream.peek() === '"') {
        stream.next();
        while (!stream.eol()) {
          if (stream.next() === '"') break;
        }
        return "string";
      }
      if (stream.match(/^0[xX][0-9a-fA-F]+/) || stream.match(/^\d+\.\d*([eE][-+]?\d+)?/) || stream.match(/^\d+/)) {
        return "number";
      }
      const word = stream.match(/^[A-Za-z_][A-Za-z0-9_]*/) as RegExpMatchArray | null;
      if (word) {
        const w = word[0];
        const kind = (KEYWORDS as Record<string, Kind>)[w];
        if (kind) {
          if (TYPE_KINDS.has(kind)) return "typeName";
          if (BLOCK_KINDS.has(kind)) return "definitionKeyword";
          if (DIRECTION_KINDS.has(kind)) return "modifier";
          if (ATOM_KINDS.has(kind)) return "bool";
          if (OPERATOR_WORD_KINDS.has(kind)) return "operatorKeyword";
          return "keyword";
        }
        const lower = w.toLowerCase();
        if (entryPoints.has(lower)) return "macroName";
        // Only a call position counts as a system function — a global
        // that happens to share a name stays a plain variable.
        if (builtins.has(lower) && /^\s*\(/.test(stream.string.slice(stream.pos))) {
          return "variableName.function.standard";
        }
        if (/^\s*\(/.test(stream.string.slice(stream.pos))) return "variableName.function";
        return "variableName";
      }
      if (stream.match(/^(==|!=|<=|>=|&&|\|\||\^\^|[-+*/%<>=!&|^])/)) return "operator";
      if (stream.match(/^[{}()[\],;:]/)) return "punctuation";
      stream.next();
      return null;
    },
    languageData: {
      commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
      closeBrackets: { brackets: ["(", "[", "{", '"'] },
      indentOnInput: /^\s*\}$/,
    },
  };
  return StreamLanguage.define(parser);
}
