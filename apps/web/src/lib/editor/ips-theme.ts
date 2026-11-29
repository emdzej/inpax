/**
 * CodeMirror theme for the IPS editor, built from the app's existing
 * palette only: bimmerz-theme neutrals (`--theme-*`), the BMW M
 * identity colours (`--m-light` / `--m-dark` / `--m-red`) and the
 * inpax accent from tailwind.config.ts. `--ips-number` / `--ips-accent`
 * are defined in app.css so light/dark pick the readable variant.
 */
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

const v = (name: string, alpha?: number) =>
  alpha === undefined ? `rgb(var(${name}))` : `rgb(var(${name}) / ${alpha})`;

const theme = EditorView.theme({
  "&": {
    height: "100%",
    color: v("--theme-text-primary"),
    backgroundColor: v("--theme-surface"),
    fontSize: "13px",
  },
  ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", lineHeight: "1.5" },
  ".cm-content": { caretColor: v("--theme-text-primary") },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: v("--theme-text-primary") },
  ".cm-gutters": {
    backgroundColor: v("--theme-bg"),
    color: v("--theme-text-muted"),
    borderRight: `1px solid ${v("--theme-border-subtle")}`,
  },
  ".cm-activeLine": { backgroundColor: v("--theme-elevated", 0.5) },
  ".cm-activeLineGutter": { backgroundColor: v("--theme-elevated"), color: v("--theme-text-secondary") },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: v("--m-light", 0.22),
  },
  ".cm-matchingBracket": { backgroundColor: v("--m-light", 0.18), outline: `1px solid ${v("--m-light", 0.4)}` },
  ".cm-searchMatch": { backgroundColor: v("--m-red", 0.18) },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: v("--m-red", 0.32) },
  ".cm-tooltip": {
    backgroundColor: v("--theme-surface"),
    color: v("--theme-text-primary"),
    border: `1px solid ${v("--theme-border-strong")}`,
    borderRadius: "4px",
    boxShadow: "0 4px 14px rgb(0 0 0 / 0.18)",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: v("--m-light", 0.22),
    color: v("--theme-text-primary"),
  },
  ".cm-completionDetail": { color: v("--theme-text-secondary"), fontStyle: "normal", marginLeft: "0.75em" },
  ".cm-completionInfo": { maxWidth: "36rem" },
  ".cm-panels": { backgroundColor: v("--theme-bg"), color: v("--theme-text-primary") },
  ".cm-panels input, .cm-panels button": { color: "inherit" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: `underline wavy ${v("--m-red")}` },
  ".cm-diagnostic-error": { borderLeftColor: v("--m-red") },
});

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.definitionKeyword, t.operatorKeyword], color: v("--m-light"), fontWeight: "600" },
  { tag: t.typeName, color: v("--m-light") },
  { tag: t.modifier, color: v("--theme-text-secondary"), fontStyle: "italic" },
  { tag: [t.string], color: v("--m-red") },
  { tag: [t.number, t.bool], color: v("--ips-number") },
  { tag: [t.lineComment, t.blockComment], color: v("--theme-text-muted"), fontStyle: "italic" },
  { tag: t.processingInstruction, color: v("--ips-accent"), fontWeight: "600" },
  { tag: t.macroName, color: v("--ips-accent"), fontWeight: "600" },
  { tag: t.standard(t.function(t.variableName)), color: v("--ips-accent") },
  { tag: t.function(t.variableName), color: v("--theme-text-primary"), fontWeight: "600" },
  { tag: [t.operator, t.punctuation], color: v("--theme-text-secondary") },
]);

export const ipsTheme: Extension = [theme, syntaxHighlighting(highlight)];
