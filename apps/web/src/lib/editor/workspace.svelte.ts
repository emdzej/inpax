/**
 * IPS editor workspace — open documents, file sources, compile / run.
 *
 * Every file lives under a virtual absolute path so the compiler's
 * preprocessor can resolve `#include`s across sources uniformly:
 *
 *   /install/CFGDAT/…          INPA install (read-only VFS)
 *   /install/SGDAT/…           INPA install — inpa.h, BMW_STD.H, …
 *   /install/NCSEXPER/SGDAT/…  NCS Expert — CABI.H
 *   /folder/<rel>              user-picked folder (File System Access, read/write)
 *   /file/<name>               single file opened via the file picker (read/write)
 *   /drafts/<name>             browser storage (OPFS), autosaved
 *   /new/<name>                unsaved buffer
 *
 * Include search order: the source's own directory (preprocessor
 * default), then the open folder's root, then the target's header
 * directories in the install.
 */
import {
  collectIncludes,
  compileSource,
  getTarget,
  type CompileDiagnostic,
  type CompileResult,
  type CompileTarget,
  type Program,
} from "@emdzej/inpax-compiler-core/browser";
import type { IpoEntry } from "@emdzej/inpax-web-provider";
import type { VirtualDirectory } from "@emdzej/bimmerz-vfs";
import { app } from "../state.svelte.js";
import {
  editorFolderPermission,
  loadEditorFolderHandle,
  saveEditorFolderHandle,
} from "../install-storage.js";
import { decodeCp1252, encodeCp1252 } from "./cp1252.js";

export type DocSource = "install" | "folder" | "file" | "draft" | "new";

export interface EditorDoc {
  id: number;
  /** Virtual absolute path (see module doc). */
  path: string;
  name: string;
  source: DocSource;
  text: string;
  /** Text as last loaded / saved — `text !== savedText` means dirty. */
  savedText: string;
  readonly: boolean;
  target: CompileTarget;
  /** Target follows the content (`cabi.h` / `cabimain` → NCS) until the user picks one. */
  targetAuto: boolean;
  /** Bumped when `text` is replaced from outside the editor (reload, revert). */
  revision: number;
  /**
   * Line ending the file uses on disk. `text` is always LF (CodeMirror
   * normalises line breaks); saves and downloads restore this.
   */
  eol: "\n" | "\r\n";
}

export interface FileItem {
  path: string;
  name: string;
}

export interface FileGroup {
  id: string;
  label: string;
  items: FileItem[];
}

export interface CompileState {
  docId: number;
  /** Buffer text the result was compiled from — stale once the doc changes. */
  text: string;
  target: CompileTarget;
  result: CompileResult;
  /** ms */
  elapsed: number;
  at: Date;
}

const SOURCE_EXT = /\.(ips|h)$/i;
const DRAFTS_DIR = "ips-drafts";
const TABS_KEY = "inpax.web.editor.tabs";

interface WorkspaceState {
  docs: EditorDoc[];
  activeId: number | null;
  folderName: string | null;
  /** A persisted folder whose permission needs a click to re-grant. */
  folderPending: string | null;
  folderTree: FileItem[];
  drafts: FileItem[];
  installGroups: FileGroup[];
  compile: CompileState | null;
  compiling: boolean;
  status: string | null;
  error: string | null;
}

export const ws = $state<WorkspaceState>({
  docs: [],
  activeId: null,
  folderName: null,
  folderPending: null,
  folderTree: [],
  drafts: [],
  installGroups: [],
  compile: null,
  compiling: false,
  status: null,
  error: null,
});

/* Non-reactive handles. */
let folderHandle: FileSystemDirectoryHandle | null = null;
let pendingFolderHandle: FileSystemDirectoryHandle | null = null;
const fileHandles = new Map<string, FileSystemFileHandle>();
const installCache = new Map<string, string | undefined>();
let lastProgram: Program | undefined;
let nextId = 1;

export function activeDoc(): EditorDoc | undefined {
  return ws.docs.find((d) => d.id === ws.activeId);
}

export function isDirty(doc: EditorDoc): boolean {
  return doc.text !== doc.savedText;
}

/** Last program the compiler parsed (for completion / hover). */
export function currentProgram(): Program | undefined {
  return lastProgram;
}

export function detectTarget(text: string): CompileTarget {
  return /#\s*include\s+["<]cabi\.h[">]/i.test(text) || /^\s*cabimain\s*\(/im.test(text) ? "ncs" : "inpa";
}

export const supportsFsAccess =
  typeof window !== "undefined" && "showDirectoryPicker" in window && "showOpenFilePicker" in window;

/* ── Path helpers ─────────────────────────────────────────────────── */

function splitPath(path: string): string[] {
  return path.split("/").filter(Boolean);
}

function basename(path: string): string {
  const parts = splitPath(path);
  return parts[parts.length - 1] ?? path;
}

/* ── Install (read-only VFS) ──────────────────────────────────────── */

async function installDir(sub: string[]): Promise<VirtualDirectory | null> {
  const install = app.install;
  if (!install) return null;
  const [first, ...rest] = sub;
  let dir: VirtualDirectory | null =
    first?.toUpperCase() === "CFGDAT"
      ? install.cfgdat
      : first?.toUpperCase() === "SGDAT"
        ? install.sgdat
        : first?.toUpperCase() === "NCSEXPER"
          ? await install.root.dir("NCSEXPER")
          : null;
  for (const part of rest) {
    if (!dir) return null;
    dir = await dir.dir(part);
  }
  return dir;
}

async function readInstall(rel: string[]): Promise<string | undefined> {
  const key = rel.join("/").toLowerCase();
  if (installCache.has(key)) return installCache.get(key);
  const dir = await installDir(rel.slice(0, -1));
  const file = dir ? await dir.file(rel[rel.length - 1]) : null;
  const text = file ? decodeCp1252(await file.arrayBuffer()) : undefined;
  installCache.set(key, text);
  return text;
}

async function listInstall(rel: string[]): Promise<string[] | undefined> {
  const dir = await installDir(rel);
  if (!dir) return undefined;
  return (await dir.entries()).map((e) => e.name);
}

export async function refreshInstallFiles(): Promise<void> {
  installCache.clear();
  const groups: FileGroup[] = [];
  const add = async (id: string, label: string, rel: string[]) => {
    const names = await listInstall(rel).catch(() => undefined);
    if (!names) return;
    const items = names
      .filter((n) => SOURCE_EXT.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      .map((name) => ({ name, path: `/install/${rel.join("/")}/${name}` }));
    if (items.length) groups.push({ id, label, items });
  };
  await add("cfgdat", "Install · CFGDAT", ["CFGDAT"]);
  await add("sgdat", "Install · SGDAT", ["SGDAT"]);
  await add("ncs", "Install · NCSEXPER/SGDAT", ["NCSEXPER", "SGDAT"]);
  ws.installGroups = groups;
}

/* ── Folder (File System Access, read/write) ──────────────────────── */

async function folderDirHandle(parts: string[], create = false): Promise<FileSystemDirectoryHandle | null> {
  let dir = folderHandle;
  for (const part of parts) {
    if (!dir) return null;
    try {
      dir = await dir.getDirectoryHandle(part, { create });
    } catch {
      return null;
    }
  }
  return dir;
}

async function folderFileHandle(rel: string[], create = false): Promise<FileSystemFileHandle | null> {
  const dir = await folderDirHandle(rel.slice(0, -1), create);
  if (!dir) return null;
  try {
    return await dir.getFileHandle(rel[rel.length - 1], { create });
  } catch {
    return null;
  }
}

async function listFolder(rel: string[]): Promise<string[] | undefined> {
  const dir = await folderDirHandle(rel);
  if (!dir) return undefined;
  const names: string[] = [];
  for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
  return names;
}

async function scanFolder(): Promise<void> {
  const items: FileItem[] = [];
  const walk = async (dir: FileSystemDirectoryHandle, prefix: string, depth: number) => {
    const entries: [string, FileSystemHandle][] = [];
    for await (const entry of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
      entries.push(entry);
    }
    entries.sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    for (const [name, handle] of entries) {
      if (items.length > 2000) return;
      if (handle.kind === "file" && SOURCE_EXT.test(name)) {
        items.push({ name: prefix + name, path: `/folder/${prefix}${name}` });
      } else if (handle.kind === "directory" && depth < 3 && !name.startsWith(".")) {
        await walk(handle as FileSystemDirectoryHandle, `${prefix}${name}/`, depth + 1);
      }
    }
  };
  if (folderHandle) await walk(folderHandle, "", 0);
  ws.folderTree = items;
}

async function adoptFolder(handle: FileSystemDirectoryHandle): Promise<void> {
  folderHandle = handle;
  pendingFolderHandle = null;
  ws.folderPending = null;
  ws.folderName = handle.name;
  await scanFolder();
}

export async function pickFolder(): Promise<void> {
  try {
    const handle = await (
      window as unknown as { showDirectoryPicker(o: { mode: string }): Promise<FileSystemDirectoryHandle> }
    ).showDirectoryPicker({ mode: "readwrite" });
    await adoptFolder(handle);
    await saveEditorFolderHandle(handle);
  } catch (err) {
    if ((err as DOMException)?.name !== "AbortError") ws.error = `Could not open folder: ${String(err)}`;
  }
}

/** Re-grant access to the persisted folder (must run in a click handler). */
export async function resumeFolder(): Promise<void> {
  if (!pendingFolderHandle) return;
  if ((await editorFolderPermission(pendingFolderHandle, true)) === "granted") {
    await adoptFolder(pendingFolderHandle);
  }
}

export async function closeFolder(): Promise<void> {
  folderHandle = null;
  ws.folderName = null;
  ws.folderTree = [];
  await saveEditorFolderHandle(null);
}

export async function refreshFolder(): Promise<void> {
  await scanFolder();
}

/* ── Drafts (OPFS) ────────────────────────────────────────────────── */

async function draftsDir(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(DRAFTS_DIR, { create: true });
  } catch {
    return null;
  }
}

async function readDraft(name: string): Promise<string | undefined> {
  const dir = await draftsDir();
  try {
    const file = await (await dir!.getFileHandle(name)).getFile();
    return decodeCp1252(await file.arrayBuffer());
  } catch {
    return undefined;
  }
}

async function writeDraft(name: string, text: string): Promise<void> {
  const dir = await draftsDir();
  if (!dir) throw new Error("browser storage (OPFS) is unavailable");
  const handle = await dir.getFileHandle(name, { create: true });
  const w = await handle.createWritable();
  await w.write(encodeCp1252(text) as BufferSource);
  await w.close();
}

export async function refreshDrafts(): Promise<void> {
  const dir = await draftsDir();
  const items: FileItem[] = [];
  if (dir) {
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
      if (SOURCE_EXT.test(name)) items.push({ name, path: `/drafts/${name}` });
    }
  }
  items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  ws.drafts = items;
}

export async function deleteDraft(name: string): Promise<void> {
  const dir = await draftsDir();
  await dir?.removeEntry(name).catch(() => undefined);
  const doc = ws.docs.find((d) => d.path === `/drafts/${name}`);
  if (doc) closeDoc(doc.id, true);
  await refreshDrafts();
}

/* ── Unified virtual FS ───────────────────────────────────────────── */

/**
 * Last-resort `inpa.h` when neither the install nor the folder has one.
 * The real INPA.H is nothing but `extern` declarations of the system
 * functions, which the compiler already knows per target and skips —
 * so an empty stand-in compiles identically. (CABI.H also defines the
 * COAPI_* error constants scripts use, so it gets no stand-in.)
 */
const BUILTIN_HEADERS: Record<string, string> = {
  "inpa.h": "// inpax built-in stand-in for INPA.H — system functions are built into the compiler.\n",
};

async function readVirtual(path: string): Promise<string | undefined> {
  const [root, ...rel] = splitPath(path);
  switch (root) {
    case "builtin":
      return rel.length === 1 ? BUILTIN_HEADERS[rel[0]] : undefined;
    case "install":
      return readInstall(rel);
    case "folder": {
      const h = await folderFileHandle(rel);
      return h ? decodeCp1252(await (await h.getFile()).arrayBuffer()) : undefined;
    }
    case "file": {
      const h = fileHandles.get(path);
      return h ? decodeCp1252(await (await h.getFile()).arrayBuffer()) : undefined;
    }
    case "drafts":
      return rel.length === 1 ? readDraft(rel[0]) : undefined;
    default:
      return undefined;
  }
}

async function listVirtual(path: string): Promise<string[] | undefined> {
  const [root, ...rel] = splitPath(path);
  switch (root) {
    case "builtin":
      return rel.length === 0 ? Object.keys(BUILTIN_HEADERS) : undefined;
    case "install":
      return listInstall(rel);
    case "folder":
      return listFolder(rel);
    case "drafts":
      return rel.length === 0 ? ws.drafts.map((d) => d.name) : undefined;
    default:
      return undefined;
  }
}

function includePathsFor(target: CompileTarget): string[] {
  const paths: string[] = [];
  if (folderHandle) paths.push("/folder");
  if (target === "ncs") paths.push("/install/NCSEXPER/SGDAT", "/install/SGDAT");
  else paths.push("/install/SGDAT", "/install/CFGDAT", "/builtin");
  return paths;
}

/* ── Documents ────────────────────────────────────────────────────── */

function normalizeEol(text: string): { text: string; eol: "\n" | "\r\n" } {
  return { text: text.replace(/\r\n?/g, "\n"), eol: /\r\n/.test(text) ? "\r\n" : "\n" };
}

/** Buffer text with the file's own line endings, for writing. */
function onDisk(doc: EditorDoc): string {
  return doc.eol === "\r\n" ? doc.text.replace(/\n/g, "\r\n") : doc.text;
}

function addDoc(init: Omit<EditorDoc, "id" | "revision" | "savedText" | "target" | "targetAuto" | "eol"> & {
  target?: CompileTarget;
  savedText?: string;
}): EditorDoc {
  // Spread first: callers pass `target: undefined` to mean "detect", and
  // a trailing spread would overwrite the detected target with it.
  const { text, eol } = normalizeEol(init.text);
  const doc: EditorDoc = {
    ...init,
    text,
    eol,
    id: nextId++,
    savedText: init.savedText === undefined ? text : normalizeEol(init.savedText).text,
    target: init.target ?? detectTarget(init.text),
    targetAuto: init.target === undefined,
    revision: 0,
  };
  ws.docs.push(doc);
  ws.activeId = doc.id;
  persistTabs();
  return ws.docs[ws.docs.length - 1];
}

function sourceOf(path: string): DocSource {
  const root = splitPath(path)[0];
  return root === "install" || root === "folder" || root === "file" || root === "drafts"
    ? (root === "drafts" ? "draft" : (root as DocSource))
    : "new";
}

export async function openPath(path: string, target?: CompileTarget): Promise<void> {
  const existing = ws.docs.find((d) => d.path === path);
  if (existing) {
    ws.activeId = existing.id;
    return;
  }
  const text = await readVirtual(path);
  if (text === undefined) {
    ws.error = `Cannot read ${path}`;
    return;
  }
  const source = sourceOf(path);
  addDoc({ path, name: basename(path), source, text, readonly: source === "install", target });
}

const TEMPLATES: Record<CompileTarget, string> = {
  inpa: `#include "inpa.h"

// Global variables
string title = "My INPA script";

inpainit()
{
  INPAapiInit();
  settitle(title);
  setmenu(m_main);
  setscreen(s_main, TRUE);
}

inpaexit()
{
  INPAapiEnd();
}

MENU m_main()
{
  INIT
  {
    setmenutitle("Main menu");
  }
  ITEM(10, "Exit")
  {
    exit();
  }
}

SCREEN s_main()
{
  ftextout("Hello from inpax", 1, 0, 1, 0);
}
`,
  ncs: `#include "cabi.h"

// NCS Expert (CABI) script — compiled to IPO v1 (experimental target)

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

  CDHGetCabdPar("JOBNAME", JobName, Status);
  TestCDHFehler(Status);

  if (JobName == "JOB_ERMITTELN")
  {
    // report the jobs this script implements
  }
  CDHSetReturnVal(0);
}

cabiexit()
{
  CDHapiEnd();
}
`,
};

export function newDoc(target: CompileTarget = "inpa"): void {
  let n = 1;
  while (ws.docs.some((d) => d.name === `Untitled-${n}.ips`)) n++;
  addDoc({
    path: `/new/Untitled-${n}.ips`,
    name: `Untitled-${n}.ips`,
    source: "new",
    text: TEMPLATES[target],
    savedText: "",
    readonly: false,
    target,
  });
}

/** Open a single file via the system picker (read/write when FSA is available). */
export async function openFileFromDisk(): Promise<void> {
  if (supportsFsAccess) {
    try {
      const [handle] = await (
        window as unknown as {
          showOpenFilePicker(o: unknown): Promise<FileSystemFileHandle[]>;
        }
      ).showOpenFilePicker({
        types: [{ description: "INPA source", accept: { "text/plain": [".ips", ".h", ".IPS", ".H"] } }],
        excludeAcceptAllOption: false,
      });
      let path = `/file/${handle.name}`;
      for (let i = 2; fileHandles.has(path) && !(await fileHandles.get(path)!.isSameEntry(handle)); i++) {
        path = `/file/${i}/${handle.name}`;
      }
      fileHandles.set(path, handle);
      await openPath(path);
    } catch (err) {
      if ((err as DOMException)?.name !== "AbortError") ws.error = `Could not open file: ${String(err)}`;
    }
    return;
  }
  // Fallback (Firefox / Safari): read-only import into an unsaved buffer.
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".ips,.h,.IPS,.H";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const text = decodeCp1252(await file.arrayBuffer());
    addDoc({ path: `/new/${file.name}`, name: file.name, source: "new", text, savedText: "", readonly: false });
  };
  input.click();
}

export function closeDoc(id: number, force = false): boolean {
  const i = ws.docs.findIndex((d) => d.id === id);
  if (i < 0) return true;
  const doc = ws.docs[i];
  if (!force && isDirty(doc) && doc.source !== "draft" && !confirm(`Discard unsaved changes to ${doc.name}?`)) {
    return false;
  }
  ws.docs.splice(i, 1);
  if (ws.activeId === id) ws.activeId = ws.docs[Math.min(i, ws.docs.length - 1)]?.id ?? null;
  if (ws.compile?.docId === id) ws.compile = null;
  persistTabs();
  return true;
}

const draftTimers = new Map<number, ReturnType<typeof setTimeout>>();

/** Editor → workspace: buffer changed. Drafts autosave after a pause. */
export function updateText(id: number, text: string): void {
  const doc = ws.docs.find((d) => d.id === id);
  if (!doc) return;
  doc.text = text;
  if (doc.targetAuto) doc.target = detectTarget(text);
  if (doc.source === "draft") {
    clearTimeout(draftTimers.get(id));
    draftTimers.set(
      id,
      setTimeout(() => {
        const snapshot = doc.text;
        void writeDraft(doc.name, onDisk(doc)).then(() => (doc.savedText = snapshot));
      }, 800),
    );
  }
}

export function setTarget(id: number, target: CompileTarget): void {
  const doc = ws.docs.find((d) => d.id === id);
  if (!doc) return;
  doc.target = target;
  doc.targetAuto = false;
  persistTabs();
}

/** Save in place where possible; otherwise to drafts / the folder under `name`. */
export async function saveDoc(doc: EditorDoc): Promise<boolean> {
  try {
    if (doc.source === "folder") {
      const h = await folderFileHandle(splitPath(doc.path).slice(1));
      if (!h) throw new Error("file is no longer in the folder (or access was revoked)");
      await writeFileHandle(h, onDisk(doc));
    } else if (doc.source === "file") {
      const h = fileHandles.get(doc.path);
      if (!h) throw new Error("file handle lost — reopen the file");
      await writeFileHandle(h, onDisk(doc));
    } else if (doc.source === "draft") {
      await writeDraft(doc.name, onDisk(doc));
    } else {
      return false; // install / new → caller shows Save As
    }
    doc.savedText = doc.text;
    ws.status = `Saved ${doc.name}`;
    return true;
  } catch (err) {
    ws.error = `Save failed: ${String(err instanceof Error ? err.message : err)}`;
    return false;
  }
}

/**
 * Write `doc` to drafts / the folder under `name`. Save-as moves the tab
 * to the new file; a copy (`copy: true`) opens the new file in its own
 * tab and leaves `doc` as it was.
 */
export async function saveDocAs(
  doc: EditorDoc,
  dest: "drafts" | "folder",
  name: string,
  copy = false,
): Promise<void> {
  const clean = name.trim().replace(/[\\/:*?"<>|]/g, "_");
  if (!clean) return;
  try {
    if (dest === "folder") {
      if (!folderHandle) throw new Error("no folder open");
      const rel = splitPath(clean);
      const h = await folderFileHandle(rel, true);
      if (!h) throw new Error(`cannot create ${clean}`);
      await writeFileHandle(h, onDisk(doc));
      await scanFolder();
      if (copy) await openCopy(`/folder/${rel.join("/")}`, doc);
      else retarget(doc, `/folder/${rel.join("/")}`, "folder");
    } else {
      await writeDraft(clean, onDisk(doc));
      await refreshDrafts();
      if (copy) await openCopy(`/drafts/${clean}`, doc);
      else retarget(doc, `/drafts/${clean}`, "draft");
    }
    if (!copy) doc.savedText = doc.text;
    ws.status = `Saved ${copy ? "copy " : ""}${clean}`;
  } catch (err) {
    ws.error = `Save failed: ${String(err instanceof Error ? err.message : err)}`;
  }
}

async function openCopy(path: string, from: EditorDoc): Promise<void> {
  const existing = ws.docs.find((d) => d.path === path);
  if (existing) closeDoc(existing.id, true); // overwritten on disk — reload it
  await openPath(path, from.targetAuto ? undefined : from.target);
}

function retarget(doc: EditorDoc, path: string, source: DocSource): void {
  doc.path = path;
  doc.name = basename(path);
  doc.source = source;
  doc.readonly = false;
  persistTabs();
}

async function writeFileHandle(h: FileSystemFileHandle, text: string): Promise<void> {
  const w = await h.createWritable();
  await w.write(encodeCp1252(text) as BufferSource);
  await w.close();
}

/** Reload a document from its source, discarding local edits. */
export async function revertDoc(doc: EditorDoc): Promise<void> {
  if (doc.source === "install") installCache.delete(splitPath(doc.path).slice(1).join("/").toLowerCase());
  const text = await readVirtual(doc.path);
  if (text === undefined) return;
  const n = normalizeEol(text);
  doc.text = n.text;
  doc.savedText = n.text;
  doc.eol = n.eol;
  doc.revision++;
}

/* ── Compile / run ────────────────────────────────────────────────── */

/** Compile `text` as `doc` (defaults to its buffer). Includes see unsaved buffers of other tabs. */
export async function compileDocText(doc: EditorDoc, text = doc.text): Promise<CompileResult> {
  const overlay = new Map(ws.docs.map((d) => [d.path, d.id === doc.id ? text : d.text]));
  const includePaths = includePathsFor(doc.target);
  const collected = await collectIncludes(text, {
    filePath: doc.path,
    includePaths,
    overlay,
    files: { readFile: readVirtual, listDir: listVirtual },
  });
  const result = compileSource(text, {
    filePath: doc.path,
    includePaths,
    fileReader: collected.fileReader,
    listDir: collected.listDir,
    target: doc.target,
  });
  if (result.program) lastProgram = result.program;
  return result;
}

function record(doc: EditorDoc, text: string, result: CompileResult, elapsed: number): CompileState {
  ws.compile = { docId: doc.id, text, target: doc.target, result, elapsed, at: new Date() };
  return ws.compile;
}

/**
 * Compile `doc`'s buffer and record the result (Problems panel, Run,
 * Download). Used by both the linter (debounced, as you type) and the
 * explicit Compile action.
 */
export async function compileAndRecord(doc: EditorDoc, text = doc.text): Promise<CompileState> {
  const t0 = performance.now();
  const result = await compileDocText(doc, text);
  return record(doc, text, result, performance.now() - t0);
}

/** Up-to-date compile of the active doc — reuses the last result when the text is unchanged. */
export async function compileActive(force = false): Promise<CompileState | null> {
  const doc = activeDoc();
  if (!doc) return null;
  const c = ws.compile;
  if (!force && c && c.docId === doc.id && c.text === doc.text && c.target === doc.target) return c;
  ws.compiling = true;
  ws.error = null;
  try {
    const state = await compileAndRecord(doc);
    ws.status = state.result.bytes
      ? `Compiled ${doc.name} → ${state.result.bytes.length} bytes · ${getTarget(doc.target).label}`
      : `${state.result.diagnostics.length} error${state.result.diagnostics.length === 1 ? "" : "s"} in ${doc.name}`;
    return state;
  } catch (err) {
    ws.error = `Compile failed: ${String(err)}`;
    return null;
  } finally {
    ws.compiling = false;
  }
}

/** Headers (`.h`) are compiled only through the scripts that include them. */
export function isHeader(doc: EditorDoc): boolean {
  return /\.h$/i.test(doc.name);
}

/**
 * Diagnostics worth showing for `doc`: a header compiled on its own
 * always lacks the entry points, which says nothing about the header.
 */
export function visibleDiagnostics(doc: EditorDoc, diagnostics: readonly CompileDiagnostic[]): CompileDiagnostic[] {
  if (!isHeader(doc)) return [...diagnostics];
  return diagnostics.filter((d) => !(d.stage === "semantic" && /^missing required function /.test(d.message)));
}

export function ipoName(doc: EditorDoc): string {
  return doc.name.replace(/\.(ips|h)$/i, "") + ".IPO";
}

export function downloadBytes(name: string, bytes: Uint8Array, type = "application/octet-stream"): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadSource(doc: EditorDoc): void {
  downloadBytes(doc.name, encodeCp1252(onDisk(doc)), "text/plain");
}

/** Write the compiled IPO next to its source (folder / single-file docs). */
export async function saveIpoBeside(doc: EditorDoc, bytes: Uint8Array): Promise<void> {
  const name = ipoName(doc);
  try {
    if (doc.source !== "folder") throw new Error("only for files in the open folder");
    const rel = splitPath(doc.path).slice(1, -1);
    const h = await folderFileHandle([...rel, name], true);
    if (!h) throw new Error(`cannot create ${name}`);
    const w = await h.createWritable();
    await w.write(bytes as BufferSource);
    await w.close();
    ws.status = `Wrote ${[...rel, name].join("/")}`;
  } catch (err) {
    ws.error = `Could not write ${name}: ${String(err instanceof Error ? err.message : err)}`;
  }
}

/** Hand compiled bytes to the runner as a synthetic IPO entry and switch to it. */
export function runCompiled(doc: EditorDoc, bytes: Uint8Array): void {
  const name = ipoName(doc);
  const copy = bytes.slice();
  const file = {
    name,
    size: copy.length,
    arrayBuffer: async () => copy.buffer.slice(0) as ArrayBuffer,
  };
  const entry: IpoEntry = {
    name,
    origin: "EDITOR",
    open: async () => file,
    handle: { arrayBuffer: file.arrayBuffer },
  };
  app.selectedIpo = entry;
  app.tab = "run";
}

/* ── Session persistence ──────────────────────────────────────────── */

function persistTabs(): void {
  try {
    const tabs = ws.docs
      .filter((d) => d.source !== "new" && d.source !== "file")
      .map((d) => ({ path: d.path, target: d.targetAuto ? undefined : d.target }));
    localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
  } catch {
    /* storage full / disabled — tabs just won't restore */
  }
}

let initialised = false;

/** Load sources and restore tabs. Safe to call on every editor mount. */
export async function initWorkspace(): Promise<void> {
  await Promise.all([refreshInstallFiles(), refreshDrafts()]);
  if (initialised) return;
  initialised = true;
  const stored = await loadEditorFolderHandle();
  if (stored) {
    if ((await editorFolderPermission(stored, false)) === "granted") await adoptFolder(stored);
    else {
      pendingFolderHandle = stored;
      ws.folderPending = stored.name;
    }
  }
  try {
    const tabs = JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]") as { path: string; target?: CompileTarget }[];
    for (const t of tabs) {
      if (t.path.startsWith("/folder/") && !folderHandle) continue;
      await openPath(t.path, t.target).catch(() => undefined);
    }
    ws.error = null; // a stale tab that no longer resolves isn't worth a banner
  } catch {
    /* ignore corrupt tab state */
  }
}

/** Whether leaving the page would lose edits (drafts autosave, so they don't count). */
export function hasUnsavedWork(): boolean {
  return ws.docs.some((d) => isDirty(d) && d.source !== "draft");
}

/** Drop cached install files after the install changes. */
export function invalidateInstall(): void {
  installCache.clear();
}
