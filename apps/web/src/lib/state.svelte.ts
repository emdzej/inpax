/**
 * Top-level reactive app state.
 *
 * Built with Svelte 5 runes (`$state`) so any component reading the
 * exported `app` object re-renders when fields mutate. Keep the surface
 * shallow — components that need deep reactivity should bind directly
 * to nested `$state` objects, not derive copies via `$derived` that
 * lose the runtime tracking.
 *
 * Why a singleton: the app is single-document — one INPA install root,
 * one running script at a time. Mirrors `apps/web/src/lib/state.svelte.ts`
 * in ediabasx.
 */

import type { InpaInstall, IpoEntry } from "@emdzej/inpax-web-provider";
import { loadConfig, type WebConfig } from "./config.js";
import { getInstallSource, type InstallSource } from "./bundled-install.js";

export type AppView = "welcome" | "install" | "browse";

/** Main pane inside the browse view: run scripts, or edit / compile IPS sources. */
export type AppTab = "run" | "editor";

interface AppState {
  /** Which top-level pane is showing. Driven by the picker UI. */
  view: AppView;
  /** Run scripts vs. the IPS editor (browse view only). */
  tab: AppTab;
  /** Resolved INPA install layout, once the user picks a root. */
  install: InpaInstall | null;
  /**
   * Where the currently-loaded install came from — FSA folder pick,
   * OPFS bundle import, or remote VFS URL. Reactive mirror of the
   * localStorage marker (`getInstallSource()`); the UI's source-pill
   * tooltip and the picker's restore logic read from here so they
   * update mid-session when the user switches sources without
   * reloading the page.
   */
  installSource: InstallSource | null;
  /** IPO files under SGDAT + CFGDAT, post-discovery. */
  ipoFiles: IpoEntry[];
  /** Currently selected IPO (UI-side only — not parsed/loaded yet). */
  selectedIpo: IpoEntry | null;
  /** Most recent error to surface in the UI (banner / toast). */
  error: string | null;
  /** Connection / interface config, persisted to localStorage. */
  config: WebConfig;
  /** Settings modal visibility. */
  showSettings: boolean;
  /** Bimmerz Connect: transient session ID (not persisted). */
  connectSessionId: string | null;
  /** Bimmerz Connect: transient initiator token (not persisted). */
  connectToken: string | null;
  /** Bimmerz Connect: session prompt modal visibility. */
  showConnectSession: boolean;
}

export const app = $state<AppState>({
  view: "welcome",
  tab: "run",
  install: null,
  installSource: getInstallSource(),
  ipoFiles: [],
  selectedIpo: null,
  error: null,
  config: loadConfig(),
  showSettings: false,
  connectSessionId: null,
  connectToken: null,
  showConnectSession: false,
});
