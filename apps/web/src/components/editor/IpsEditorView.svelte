<script lang="ts">
  /**
   * IPS editor pane — source browser (drafts, open folder, install),
   * tabbed CodeMirror editor, target picker, compile / run / download,
   * and a Problems panel fed by the live compile.
   */
  import { onMount } from "svelte";
  import { TARGETS, type CompileTarget } from "@emdzej/inpax-compiler-core/browser";
  import { app } from "../../lib/state.svelte";
  import {
    ws,
    activeDoc,
    isDirty,
    initWorkspace,
    openPath,
    newDoc,
    openFileFromDisk,
    pickFolder,
    resumeFolder,
    closeFolder,
    refreshFolder,
    refreshDrafts,
    deleteDraft,
    closeDoc,
    setTarget,
    saveDoc,
    saveDocAs,
    revertDoc,
    compileActive,
    downloadBytes,
    downloadSource,
    saveIpoBeside,
    runCompiled,
    ipoName,
    hasUnsavedWork,
    supportsFsAccess,
    isHeader,
    visibleDiagnostics,
    type EditorDoc,
  } from "../../lib/editor/workspace.svelte";
  import CodeEditor from "./CodeEditor.svelte";

  let editor = $state<ReturnType<typeof CodeEditor> | undefined>();
  let filter = $state("");
  let collapsed = $state<Record<string, boolean>>({ sgdat: true, ncs: true });
  let saveAs = $state<{ doc: EditorDoc; name: string; dest: "drafts" | "folder"; copy: boolean } | null>(null);
  let panelOpen = $state(true);

  /** Toolbar button style — matches the header's Settings button. */
  const tb =
    "rounded border border-rule px-2.5 py-0.5 text-xs text-muted transition hover:border-faint hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40";

  const doc = $derived(ws.docs.find((d) => d.id === ws.activeId));
  const compile = $derived(ws.compile && doc && ws.compile.docId === doc.id ? ws.compile : null);
  const fresh = $derived(!!compile && !!doc && compile.text === doc.text && compile.target === doc.target);
  const errors = $derived(compile && doc ? visibleDiagnostics(doc, compile.result.diagnostics) : []);
  const header = $derived(!!doc && isHeader(doc));
  const target = $derived(doc ? TARGETS[doc.target] : TARGETS.inpa);

  onMount(() => {
    void initWorkspace();
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedWork()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  });

  // Re-list install headers when the install changes.
  $effect(() => {
    void app.install;
    void initWorkspace();
  });

  const match = (name: string) => !filter.trim() || name.toLowerCase().includes(filter.trim().toLowerCase());

  async function save(d: EditorDoc | undefined = doc): Promise<void> {
    if (!d) return;
    if (!(await saveDoc(d))) {
      saveAs = { doc: d, name: d.name, dest: ws.folderName ? "folder" : "drafts", copy: false };
    }
  }

  async function confirmSaveAs(): Promise<void> {
    if (!saveAs) return;
    let name = saveAs.name.trim();
    if (!/\.(ips|h)$/i.test(name)) name += ".ips";
    await saveDocAs(saveAs.doc, saveAs.dest, name, saveAs.copy);
    saveAs = null;
  }

  async function doCompile(): Promise<void> {
    panelOpen = true;
    await compileActive(true);
  }

  async function doRun(): Promise<void> {
    const d = activeDoc();
    if (!d) return;
    const c = await compileActive();
    if (c?.result.bytes) runCompiled(d, c.result.bytes);
    else panelOpen = true;
  }

  async function doDownload(): Promise<void> {
    const d = activeDoc();
    const c = await compileActive();
    if (d && c?.result.bytes) downloadBytes(ipoName(d), c.result.bytes);
    else panelOpen = true;
  }

  async function doSaveIpoBeside(): Promise<void> {
    const d = activeDoc();
    const c = await compileActive();
    if (d && c?.result.bytes) await saveIpoBeside(d, c.result.bytes);
    else panelOpen = true;
  }

  function jump(file: string, line: number, column: number): void {
    if (doc && file === doc.path) editor?.goto(line, column);
    else void openPath(file).then(() => setTimeout(() => editor?.goto(line, column), 0));
  }

  const shortPath = (p: string) => p.replace(/^\/(install|folder|drafts|file|new|builtin)\//, (_m, r) => (r === "install" ? "" : `${r}/`));

  const sourceLabel: Record<EditorDoc["source"], string> = {
    install: "install · read-only",
    folder: "folder",
    file: "file on disk",
    draft: "draft · autosaved",
    new: "unsaved",
  };
</script>

<div class="flex min-h-0 flex-1 overflow-hidden">
  <!-- ── Sources ─────────────────────────────────────────────── -->
  <aside class="flex h-full w-64 shrink-0 flex-col border-r border-divider bg-surface text-sm">
    <div class="flex flex-wrap gap-1.5 border-b border-divider p-2">
      <button type="button" class={tb} onclick={() => newDoc("inpa")} title="New INPA script (inpa.h, IPO v5)">New INPA</button>
      <button type="button" class={tb} onclick={() => newDoc("ncs")} title="New NCS Expert script (cabi.h, IPO v1 — experimental)">New NCS</button>
      <button type="button" class={tb} onclick={openFileFromDisk} title="Open an .ips / .h file from disk">Open file…</button>
      {#if supportsFsAccess}
        <button type="button" class={tb} onclick={pickFolder} title="Open a folder: browse its sources, resolve #include from it, save back">Open folder…</button>
      {/if}
    </div>
    <div class="border-b border-divider p-2">
      <input
        type="search"
        class="w-full rounded bg-elevated px-2.5 py-1 text-sm placeholder-faint outline-none focus:ring-1 focus:ring-accent"
        placeholder="Filter files…"
        bind:value={filter}
      />
    </div>

    <div class="flex-1 overflow-y-auto">
      {#snippet group(id: string, label: string, items: { path: string; name: string }[], extra?: import("svelte").Snippet)}
        {@const shown = items.filter((i) => match(i.name))}
        <div class="border-b border-divider last:border-0">
          <div class="sticky top-0 flex items-center bg-surface px-3 py-1.5 text-xs uppercase tracking-wider text-faint">
            <button
              type="button"
              class="flex-1 truncate text-left hover:text-foreground"
              onclick={() => (collapsed[id] = !collapsed[id])}
              aria-expanded={!collapsed[id]}
            >
              <span aria-hidden="true">{collapsed[id] && !filter ? "▸" : "▾"}</span>
              {label} <span>({items.length})</span>
            </button>
            {@render extra?.()}
          </div>
          {#if !collapsed[id] || filter}
            <ul>
              {#each shown as item (item.path)}
                {@const open = ws.docs.some((d) => d.path === item.path)}
                <li class="group flex items-center">
                  <button
                    type="button"
                    class="min-w-0 flex-1 truncate px-3 py-0.5 text-left hover:bg-elevated"
                    class:text-accent={doc?.path === item.path}
                    class:font-semibold={open}
                    title={item.path}
                    onclick={() => openPath(item.path)}
                  >
                    {item.name}
                  </button>
                  {#if id === "drafts"}
                    <button
                      type="button"
                      class="px-2 text-xs text-faint opacity-0 hover:text-foreground group-hover:opacity-100"
                      title="Delete draft"
                      aria-label="Delete draft {item.name}"
                      onclick={() => confirm(`Delete draft ${item.name}?`) && deleteDraft(item.name)}
                    >
                      ✕
                    </button>
                  {/if}
                </li>
              {/each}
              {#if shown.length === 0}
                <li class="px-3 py-1 text-xs text-faint">{filter ? "No matches." : "Empty."}</li>
              {/if}
            </ul>
          {/if}
        </div>
      {/snippet}

      {#snippet draftActions()}
        <button type="button" class="px-1 hover:text-foreground" title="Refresh" aria-label="Refresh drafts" onclick={refreshDrafts}>↻</button>
      {/snippet}
      {#snippet folderActions()}
        <button type="button" class="px-1 hover:text-foreground" title="Rescan folder" aria-label="Rescan folder" onclick={refreshFolder}>↻</button>
        <button type="button" class="px-1 hover:text-foreground" title="Close folder" aria-label="Close folder" onclick={closeFolder}>✕</button>
      {/snippet}

      {@render group("drafts", "Drafts (browser)", ws.drafts, draftActions)}

      {#if ws.folderName}
        {@render group("folder", `Folder · ${ws.folderName}`, ws.folderTree, folderActions)}
      {:else if ws.folderPending}
        <div class="border-b border-divider p-3 text-xs text-muted">
          <button type="button" class="{tb} w-full" onclick={resumeFolder}>Reopen folder “{ws.folderPending}”</button>
        </div>
      {/if}

      {#each ws.installGroups as g (g.id)}
        {@render group(g.id, g.label, g.items)}
      {/each}
      {#if !app.install}
        <p class="p-3 text-xs text-faint">
          No INPA install loaded. <code>inpa.h</code> falls back to a built-in stand-in; other headers
          (<code>BMW_STD.H</code>, <code>cabi.h</code>, …) need an open folder.
        </p>
      {/if}
    </div>
  </aside>

  <!-- ── Editor ──────────────────────────────────────────────── -->
  <section class="flex min-w-0 flex-1 flex-col bg-base">
    <!-- Tabs -->
    <div class="flex min-h-[2.25rem] items-end overflow-x-auto border-b border-divider bg-surface" role="tablist">
      {#each ws.docs as d (d.id)}
        <div
          class="group flex shrink-0 items-center border-r border-divider text-sm"
          class:bg-base={d.id === ws.activeId}
          class:text-muted={d.id !== ws.activeId}
        >
          <button
            type="button"
            role="tab"
            aria-selected={d.id === ws.activeId}
            class="max-w-[14rem] truncate py-1.5 pl-3 pr-1"
            title="{d.path} ({sourceLabel[d.source]})"
            onclick={() => (ws.activeId = d.id)}
          >
            {d.name}{#if isDirty(d) && d.source !== "draft"}<span class="text-accent"> ●</span>{/if}
          </button>
          <button
            type="button"
            class="px-2 py-1.5 text-xs text-faint hover:text-foreground"
            title="Close"
            aria-label="Close {d.name}"
            onclick={() => closeDoc(d.id)}
          >
            ✕
          </button>
        </div>
      {/each}
    </div>

    {#if doc}
      <!-- Toolbar -->
      <div class="flex flex-wrap items-center gap-2 border-b border-divider bg-surface px-3 py-1.5 text-sm">
        <label class="flex items-center gap-1.5 text-xs text-muted">
          Target
          <select
            class="rounded border border-rule bg-elevated px-1.5 py-0.5 text-sm text-foreground"
            value={doc.target}
            onchange={(e) => setTarget(doc.id, (e.currentTarget as HTMLSelectElement).value as CompileTarget)}
            title="INPA: inpa.h, IPO v5. NCS Expert: cabi.h, IPO v1 (experimental). Drives completion, help and the compiler."
          >
            {#each Object.values(TARGETS) as t (t.id)}
              <option value={t.id}>{t.label}{t.experimental ? " — experimental" : ""}</option>
            {/each}
          </select>
          {#if doc.targetAuto}<span class="text-faint" title="Detected from the source (cabi.h / cabimain → NCS)">auto</span>{/if}
        </label>

        <span class="mx-1 h-4 w-px bg-rule" aria-hidden="true"></span>

        <button type="button" class={tb} onclick={doCompile} disabled={ws.compiling} title="Compile (Ctrl/⌘+Enter, F7)">
          {ws.compiling ? "Compiling…" : "Compile"}
        </button>
        <button
          type="button"
          class={tb}
          onclick={doRun}
          disabled={doc.target !== "inpa" || header}
          title={header ? "Headers run through the scripts that include them" : doc.target === "inpa" ? "Compile and run in the INPA runner" : "inpax-web has no NCS Expert (CABI) runtime"}
        >
          ▶ Run
        </button>
        <button type="button" class={tb} onclick={doDownload} disabled={header} title="Compile and download the .IPO">Download .IPO</button>
        {#if doc.source === "folder"}
          <button type="button" class={tb} onclick={doSaveIpoBeside} title="Compile and write {ipoName(doc)} next to the source">Save .IPO to folder</button>
        {/if}

        <span class="mx-1 h-4 w-px bg-rule" aria-hidden="true"></span>

        <button type="button" class={tb} onclick={() => save()} title="Save (Ctrl/⌘+S)" disabled={doc.source === "draft" && !isDirty(doc)}>
          {doc.source === "install" || doc.source === "new" ? "Save as…" : "Save"}
        </button>
        <button type="button" class={tb} onclick={() => doc && (saveAs = { doc, name: doc.name, dest: ws.folderName ? "folder" : "drafts", copy: true })}>Save copy…</button>
        <button type="button" class={tb} onclick={() => downloadSource(doc!)} title="Download the source (cp1252)">Download .ips</button>
        {#if isDirty(doc) && doc.source !== "new"}
          <button type="button" class={tb} onclick={() => confirm(`Revert ${doc!.name} to the saved version?`) && revertDoc(doc!)}>Revert</button>
        {/if}

        <span class="ml-auto truncate text-xs text-faint" title={doc.path}>
          {sourceLabel[doc.source]}{#if target.experimental}&nbsp;· <span class="text-amber-600 dark:text-amber-400">experimental target</span>{/if}
        </span>
      </div>

      {#if ws.error}
        <div role="alert" class="flex items-start gap-3 border-b border-rule bg-red-50 px-3 py-1.5 text-sm text-red-900 dark:bg-red-950/60 dark:text-red-100">
          <span class="flex-1 break-words">{ws.error}</span>
          <button type="button" class="text-xs opacity-70 hover:opacity-100" aria-label="Dismiss" onclick={() => (ws.error = null)}>✕</button>
        </div>
      {/if}

      <div class="min-h-0 flex-1">
        <CodeEditor bind:this={editor} {doc} onsave={() => save()} oncompile={doCompile} />
      </div>

      <!-- Problems / output -->
      <div class="border-t border-divider bg-surface text-sm">
        <button
          type="button"
          class="flex w-full items-center gap-2 px-3 py-1 text-left text-xs text-muted hover:text-foreground"
          onclick={() => (panelOpen = !panelOpen)}
          aria-expanded={panelOpen}
        >
          <span aria-hidden="true">{panelOpen ? "▾" : "▸"}</span>
          {#if !compile}
            Problems
          {:else if errors.length}
            <span class="font-semibold text-red-700 dark:text-red-300">{errors.length} problem{errors.length === 1 ? "" : "s"}</span>
          {:else if header}
            <span class="text-green-700 dark:text-green-400">✓ header parses</span>
            · checked standalone; it compiles as part of the scripts that include it
          {:else}
            <span class="text-green-700 dark:text-green-400">✓ {compile.result.bytes?.length} bytes</span>
            · {TARGETS[compile.target].label} · {compile.result.includes.length} include{compile.result.includes.length === 1 ? "" : "s"} · {compile.elapsed.toFixed(0)} ms
          {/if}
          {#if compile && !fresh}<span class="text-faint">(outdated)</span>{/if}
          {#if ws.status}<span class="ml-auto truncate text-faint">{ws.status}</span>{/if}
        </button>
        {#if panelOpen && compile}
          <div class="max-h-40 overflow-y-auto border-t border-divider px-3 py-1.5 font-mono text-xs">
            {#each errors as d, i (i)}
              <button
                type="button"
                class="block w-full truncate rounded px-1 text-left hover:bg-elevated"
                title={d.message}
                onclick={() => jump(d.file, d.line, d.column)}
              >
                <span class="text-red-700 dark:text-red-300">error</span>
                <span class="text-muted">{shortPath(d.file)}:{d.line}:{d.column}</span>
                <span class="text-faint">[{d.stage}]</span>
                {d.message}
              </button>
            {/each}
            {#if !errors.length}
              <div class="text-muted">
                Includes:
                {#each compile.result.includes as inc, i (inc)}
                  {#if i > 0}, {/if}<button type="button" class="hover:text-foreground hover:underline" onclick={() => openPath(inc)}>{shortPath(inc)}</button>
                {:else}
                  none
                {/each}
              </div>
            {/if}
          </div>
        {/if}
      </div>
    {:else}
      <div class="flex flex-1 items-center justify-center p-8 text-center text-sm text-muted">
        <div class="max-w-md space-y-3">
          <p class="text-base text-foreground">IPS editor</p>
          <p>
            Write INPA (<code>inpa.h</code>, IPO v5) or NCS Expert (<code>cabi.h</code>, IPO v1 — experimental) scripts
            with highlighting, completion and system-function help for the chosen target, then compile, download or run them.
          </p>
          <div class="flex flex-wrap justify-center gap-2">
            <button type="button" class={tb} onclick={() => newDoc("inpa")}>New INPA script</button>
            <button type="button" class={tb} onclick={() => newDoc("ncs")}>New NCS script</button>
            <button type="button" class={tb} onclick={openFileFromDisk}>Open file…</button>
          </div>
          <p class="text-xs text-faint">Or pick a source on the left — install sources open read-only; “Save as…” copies them to drafts or your folder.</p>
        </div>
      </div>
    {/if}
  </section>
</div>

{#if saveAs}
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/40" role="presentation" onclick={(e) => e.target === e.currentTarget && (saveAs = null)}>
    <form
      class="w-96 space-y-3 rounded border border-rule bg-surface p-4 text-sm shadow-xl"
      onsubmit={(e) => {
        e.preventDefault();
        void confirmSaveAs();
      }}
    >
      <h2 class="font-semibold">{saveAs.copy ? "Save a copy of" : "Save"} {saveAs.doc.name}</h2>
      <label class="block space-y-1">
        <span class="text-xs text-muted">File name</span>
        <!-- svelte-ignore a11y_autofocus -->
        <input class="w-full rounded bg-elevated px-2 py-1 outline-none focus:ring-1 focus:ring-accent" bind:value={saveAs.name} autofocus />
      </label>
      <fieldset class="space-y-1">
        <legend class="text-xs text-muted">Location</legend>
        <label class="flex items-center gap-2"><input type="radio" bind:group={saveAs.dest} value="drafts" /> Drafts (browser storage)</label>
        <label class="flex items-center gap-2" class:opacity-50={!ws.folderName}>
          <input type="radio" bind:group={saveAs.dest} value="folder" disabled={!ws.folderName} />
          Folder{ws.folderName ? ` · ${ws.folderName}` : " (none open)"}
        </label>
      </fieldset>
      <div class="flex justify-end gap-2">
        <button type="button" class={tb} onclick={() => (saveAs = null)}>Cancel</button>
        <button type="submit" class="{tb} border-accent text-accent">Save</button>
      </div>
    </form>
  </div>
{/if}
