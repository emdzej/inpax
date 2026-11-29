<script lang="ts">
  /**
   * CodeMirror 6 host for one IPS document at a time. Keeps a separate
   * EditorState per document so undo history and selection survive tab
   * switches. Target (INPA / NCS) drives highlighting, completion and
   * the linter; switching it reconfigures compartments in place.
   *
   * The linter *is* the compiler: every pause in typing compiles the
   * buffer (includes resolved through the workspace) and records the
   * result, which the Problems panel, Run and Download reuse.
   */
  import { onDestroy, onMount } from "svelte";
  import { Compartment, EditorState, type Extension } from "@codemirror/state";
  import {
    EditorView,
    crosshairCursor,
    drawSelection,
    dropCursor,
    highlightActiveLine,
    highlightActiveLineGutter,
    highlightSpecialChars,
    keymap,
    lineNumbers,
    rectangularSelection,
  } from "@codemirror/view";
  import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
  import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from "@codemirror/language";
  import { closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
  import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
  import { linter, lintGutter, lintKeymap, type Diagnostic } from "@codemirror/lint";
  import { getTarget, type CompileDiagnostic } from "@emdzej/inpax-compiler-core/browser";
  import { ipsLanguage } from "../../lib/editor/ips-language";
  import { ipsIntel } from "../../lib/editor/ips-intel";
  import { ipsTheme } from "../../lib/editor/ips-theme";
  import {
    compileAndRecord,
    currentProgram,
    updateText,
    visibleDiagnostics,
    type EditorDoc,
  } from "../../lib/editor/workspace.svelte";

  interface Props {
    doc: EditorDoc;
    onsave: () => void;
    oncompile: () => void;
  }
  let { doc, onsave, oncompile }: Props = $props();

  let host: HTMLDivElement;
  let view: EditorView | undefined;
  const states = new Map<number, { state: EditorState; revision: number }>();
  const language = new Compartment();
  const readOnly = new Compartment();
  let shownId = -1;
  /** Target the shown state's language compartment is configured for (not reactive). */
  let lastTarget = "";

  /** Position of a compiler diagnostic in this document. */
  function toDiagnostic(state: EditorState, d: CompileDiagnostic, current: EditorDoc): Diagnostic {
    const lines = state.doc.lines;
    let line = d.line;
    let message = d.message;
    if (d.file !== current.path) {
      // Error inside an included file: pin it to the #include that
      // pulled the file in (matched by basename), else the first one.
      const base = d.file.split("/").pop()!.toLowerCase();
      let first = 0;
      line = 0;
      for (let n = 1; n <= lines; n++) {
        const m = state.doc.line(n).text.match(/^\s*#\s*include\s+["<]([^">]+)[">]/);
        if (!m) continue;
        if (!first) first = n;
        if (m[1].split(/[\\/]/).pop()!.toLowerCase() === base) {
          line = n;
          break;
        }
      }
      line = line || first || 1;
      message = `${d.file.replace(/^\/install\//, "")}:${d.line}:${d.column}: ${d.message}`;
    }
    const l = state.doc.line(Math.min(Math.max(1, line), lines));
    const from = d.file === current.path ? Math.min(l.from + d.column - 1, l.to) : l.from;
    // Underline the token at the position (or the whole line when the
    // position is synthetic / in another file).
    let to = from;
    while (to < l.to && /\w/.test(state.doc.sliceString(to, to + 1))) to++;
    if (to === from) to = d.file === current.path ? Math.min(from + 1, l.to) : l.to;
    return { from, to: Math.max(to, from), severity: d.severity, message, source: d.stage };
  }

  function lintExtension(current: EditorDoc): Extension {
    return linter(
      async (v) => {
        const text = v.state.doc.toString();
        const { result } = await compileAndRecord(current, text);
        if (v.state.doc.toString() !== text) return [];
        return visibleDiagnostics(current, result.diagnostics).map((d) => toDiagnostic(v.state, d, current));
      },
      { delay: 500 },
    );
  }

  function extensions(d: EditorDoc): Extension[] {
    const target = getTarget(d.target);
    return [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      indentUnit.of("  "),
      bracketMatching(),
      closeBrackets(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      lintGutter(),
      language.of([ipsLanguage(target), lintExtension(d)]),
      readOnly.of([EditorState.readOnly.of(d.readonly)]),
      ipsIntel({ target: () => getTarget(d.target), program: currentProgram }),
      ipsTheme,
      keymap.of([
        { key: "Mod-s", preventDefault: true, run: () => (onsave(), true) },
        { key: "Mod-Enter", preventDefault: true, run: () => (oncompile(), true) },
        { key: "F7", preventDefault: true, run: () => (oncompile(), true) },
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        ...completionKeymap,
        ...lintKeymap,
        indentWithTab,
      ]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) updateText(d.id, u.state.doc.toString());
      }),
    ];
  }

  function stateFor(d: EditorDoc): EditorState {
    const cached = states.get(d.id);
    if (cached && cached.revision === d.revision) return cached.state;
    const state = EditorState.create({ doc: d.text, extensions: extensions(d) });
    states.set(d.id, { state, revision: d.revision });
    return state;
  }

  function show(d: EditorDoc): void {
    if (!view) return;
    if (shownId !== -1 && shownId !== d.id) {
      const prev = states.get(shownId);
      if (prev) states.set(shownId, { state: view.state, revision: prev.revision });
    }
    shownId = d.id;
    lastTarget = d.target;
    view.setState(stateFor(d));
  }

  /** Move the cursor to a 1-based position and focus. */
  export function goto(line: number, column: number): void {
    if (!view) return;
    const l = view.state.doc.line(Math.min(Math.max(1, line), view.state.doc.lines));
    const pos = Math.min(l.from + Math.max(0, column - 1), l.to);
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    view.focus();
  }

  onMount(() => {
    view = new EditorView({ parent: host, state: stateFor(doc) });
    shownId = doc.id;
    lastTarget = doc.target;
  });

  onDestroy(() => view?.destroy());

  // Tab switch, or the doc's text replaced from outside (revert / reload).
  $effect(() => {
    const d = doc;
    const rev = d.revision;
    if (!view) return;
    const cached = states.get(d.id);
    if (d.id !== shownId || !cached || cached.revision !== rev) {
      if (cached && cached.revision !== rev) states.delete(d.id);
      show(d);
    }
  });

  // Target / read-only changes reconfigure the live view in place.
  $effect(() => {
    const t = doc.target;
    const ro = doc.readonly;
    if (!view || doc.id !== shownId) return;
    if (t !== lastTarget) {
      lastTarget = t;
      view.dispatch({ effects: language.reconfigure([ipsLanguage(getTarget(t)), lintExtension(doc)]) });
    }
    view.dispatch({ effects: readOnly.reconfigure([EditorState.readOnly.of(ro)]) });
  });
</script>

<div class="h-full min-h-0 overflow-hidden" bind:this={host}></div>
