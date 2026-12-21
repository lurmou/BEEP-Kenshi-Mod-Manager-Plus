// Shared domain & IPC types for BEEP Kenshi Mod Manager Plus (v1.8 TS migration).
// Field semantics and naming are intentionally aligned with Plinth (`Plinth/ui/src/lib/types.ts`)
// so core mod-management concepts, Unilang integration, and feedback payloads interoperate cleanly.

export type ModSource = 'steam' | 'local' | 'workshop' | 'vanilla';
export type IssueSeverity = 'error' | 'warning' | 'info';
export type FeedbackCategory = 'bug' | 'feature' | 'translation' | 'crash' | 'question' | 'other';
export type UnsubscribeFn = () => void;

export interface ModItem {
  filename: string;
  displayName?: string;
  author?: string;
  version?: string | number;
  source?: ModSource | string;
  active?: boolean;
  shadowed?: boolean;
  filePath?: string;
  url?: string;
  dependencies?: string[];
  referenced?: string[];
  references?: string[];
  description?: string;
  category?: string;
  workshopId?: string;
  imagePath?: string;
  __noteShown?: boolean;
  duplicateGroup?: string;
  primaryPath?: string;
  duplicateCount?: number;
  duplicates?: string[];
  hasPatchRule?: boolean;
  hasUnpatchedBackup?: boolean;
  isFixerPatch?: boolean;
  parseError?: boolean | string;
  order?: number;
  isToolPlaceholder?: boolean;
}

export interface CategoryItem {
  id: string;
  name: string;
  color?: string;
  order?: number;
  collapsed?: boolean;
  mods?: string[];
}

export interface ModTagDef {
  id: string;
  color: string;
  label?: string;
}

export interface GlobalModSlot {
  filename: string;
  category: string;
}

export interface WorkshopDetail {
  workshopId?: string;
  title?: string;
  description?: string;
  tags?: string[];
  previewUrl?: string;
  timeUpdated?: number;
}

export type ModSearchScope = 'all' | 'name' | 'filename' | 'author' | 'note';
export type ModFacet =
  | 'all'
  | 'ignored'
  | 'has-note'
  | 'inactive'
  | 'steam'
  | 'local'
  | 'dep-issues'
  | 'conflicts'
  | 'updated';

export interface ModFacetContext {
  ignoredMods?: Set<string>;
  modNotes?: Record<string, string>;
  depIssueFilenames?: Set<string>;
  conflictFilenames?: Set<string>;
  updatedWorkshopIds?: Set<string>;
  getWorkshopId?: (mod: ModItem) => string | null | undefined;
}

export interface QuickSortHit {
  filename: string;
  displayName: string;
  targetCatId: string;
  targetCatName: string;
  reasonType: 'keyword' | 'tag' | 'dependency';
  reasonDetail: string;
}

export interface QuickSortResult {
  matched: QuickSortHit[];
  unmatched: Array<{ filename: string; displayName: string }>;
}

export interface FeedbackSubmitPayload {
  category: FeedbackCategory;
  title: string;
  description: string;
  locale: string;
  diagnostics: string;
  screenshotsB64: string[];
  forceCreate?: boolean;
}

export interface FeedbackSubmitResponse {
  ok: boolean;
  id?: string;
  app?: string;
  status?: 'synced' | 'faq' | 'duplicate' | 'filtered' | string;
  target_repo?: string;
  github_issue_number?: number;
  github_issue_url?: string;
  duplicate_issue_number?: number;
  faq_reply?: string;
  screenshots?: string[];
  error?: string;
}

export interface AppConfig {
  gamePath?: string;
  steamModsPath?: string;
  kenshiPath?: string;
  workshopPath?: string;
  kenshiPatcherPath?: string;
  language?: string;
  theme?: string;
  proxyUrl?: string;
  categories?: CategoryItem[];
  modNotes?: Record<string, string>;
  modTagDefs?: ModTagDef[];
  modTags?: Record<string, string[]>;
  ignoredMods?: string[];
  workshopSeen?: Record<string, number>;
  duplicateAcknowledged?: Record<string, string>;
  dismissedCrashSignature?: string;
  [key: string]: unknown;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface SaveLoadOrderInput {
  gamePath: string;
  activeModFilenames: string[];
}

export interface RestoreLoadOrderBackupInput {
  gamePath: string;
  name: string;
}

export interface CheckModLinksInput {
  gamePath: string;
  steamMods: unknown[];
}

export interface ModLinksMutationInput {
  gamePath: string;
  mods: unknown[];
}

export interface SetDuplicatePrimaryInput {
  gamePath: string;
  filename: string;
  filePath: string;
}

export interface TranslateSyncOptions {
  useMt?: boolean;
  excludeMods?: string[];
  targetLang?: string;
}

export interface EmbeddedPanelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BeepBridgeApi {
  platform: 'win32' | 'linux' | string;

  getConfig: () => Promise<AppConfig>;
  saveConfig: (config: AppConfig) => Promise<unknown>;
  validateGamePath: (gamePath: string) => Promise<unknown>;
  setUnsavedChanges: (dirty: boolean) => Promise<unknown>;
  confirmClose: () => Promise<unknown>;
  onCloseRequested: (callback: () => void) => UnsubscribeFn;

  discoverMods: (config: AppConfig) => Promise<unknown>;
  saveLoadOrder: (data: SaveLoadOrderInput) => Promise<unknown>;
  listLoadOrderBackups: (gamePath: string) => Promise<unknown>;
  restoreLoadOrderBackup: (data: RestoreLoadOrderBackupInput) => Promise<unknown>;

  getPacks: () => Promise<unknown>;
  savePack: (pack: unknown) => Promise<unknown>;
  deletePack: (packName: string) => Promise<unknown>;
  loadModDatabase: () => Promise<unknown>;
  saveModDatabase: (data: unknown) => Promise<unknown>;

  pickFolder: () => Promise<string | null>;
  openFileDialog: (filters?: FileFilter[]) => Promise<unknown>;
  saveFileDialog: (defaultName?: string) => Promise<string | null>;
  writeFile: (path: string, content: string) => Promise<unknown>;
  allowAssetFile: (path: string) => Promise<unknown>;

  launchGame: (gamePath: string) => Promise<unknown>;
  launchFcs: (gamePath: string) => Promise<unknown>;
  relaunchAsAdmin: () => Promise<unknown>;
  onAdminRelaunchFailed: (callback: () => void) => UnsubscribeFn;
  openModsFolder: (gamePath: string) => Promise<unknown>;
  openExternal: (url: string) => Promise<unknown>;
  showInFolder: (filePath: string) => Promise<unknown>;

  checkModLinks: (data: CheckModLinksInput) => Promise<unknown>;
  createModLinks: (data: ModLinksMutationInput) => Promise<unknown>;
  removeModLinks: (data: ModLinksMutationInput) => Promise<unknown>;
  setDuplicatePrimary: (data: SetDuplicatePrimaryInput) => Promise<unknown>;

  detectSteam: () => Promise<unknown>;
  checkSteamUgcReady: (gamePath: string) => Promise<unknown>;
  subscribeWorkshopItems: (gamePath: string, workshopIds: string[]) => Promise<unknown>;
  unsubscribeWorkshopItems: (gamePath: string, workshopIds: string[]) => Promise<unknown>;
  fetchWorkshopDetails: (workshopIds: string[]) => Promise<unknown>;
  fetchSteamCollection: (input: string) => Promise<unknown>;
  findMissingDependencies: (requests: unknown[]) => Promise<unknown>;

  submitFeedback: (payload: FeedbackSubmitPayload) => Promise<FeedbackSubmitResponse>;
  getFeedbackStatus: (id: string) => Promise<FeedbackSubmitResponse>;

  discoverTranslateProviders: () => Promise<unknown>;
  ensureTranslateProvider: (providerId: string) => Promise<unknown>;
  openTranslateProviderUi: (providerId: string, route?: string) => Promise<unknown>;
  ecoTranslatePreview: (providerId: string, gamePath: string, mods: unknown[], targetLang?: string) => Promise<unknown>;
  ecoTranslateSync: (providerId: string, gamePath: string, mods: unknown[], options?: TranslateSyncOptions) => Promise<unknown>;
  ecoTranslateCancel: (providerId: string, jobId: string) => Promise<unknown>;
  checkUnilangUpdate: () => Promise<unknown>;
  installUnilangExtension: () => Promise<unknown>;
  importLocalUnilangExe: () => Promise<unknown>;
  onUnilangInstallProgress: (callback: (payload: unknown) => void) => UnsubscribeFn;
  onTranslateProgress: (callback: (payload: unknown) => void) => UnsubscribeFn;

  getAppVersion: () => Promise<string>;
  createDesktopShortcut: () => Promise<unknown>;
  checkForUpdate: () => Promise<unknown>;
  downloadUpdate: (downloadUrl: string) => Promise<unknown>;
  triggerSteamWorkshopUpdate: () => Promise<unknown>;
  testProxy: (proxy: string) => Promise<unknown>;
  setZoomFactor: (factor: number) => Promise<unknown> | void;
  getZoomFactor: () => number;

  generateConflicts: (activeMods: unknown[], gamePath: string) => Promise<unknown>;
  cancelConflicts: () => Promise<unknown>;
  invalidateConflictCache: () => Promise<unknown>;
  diffSector: (zonePath: string, gamePath: string, zx: number, zy: number) => Promise<unknown>;
  diffSectorConflict: (zonePathsByMod: unknown, gamePath: string, zx: number, zy: number) => Promise<unknown>;
  diagnoseCrashes: (gamePath: string, mods: unknown[]) => Promise<unknown>;
  scanDanglingReferences: (gamePath: string, activeMods: unknown[]) => Promise<unknown>;
  generateAutofixPatch: (gamePath: string, activeMods: unknown[]) => Promise<unknown>;

  detectExternalTools: (gamePath: string, steamPath?: string | null, customPatcherPath?: string | null) => Promise<unknown>;
  runKenshiPatcher: (
    exePath: string,
    action: string,
    modFilenames?: string[],
    gamePath?: string | null,
    steamPath?: string | null,
  ) => Promise<unknown>;
  launchKenshiFixer: (exePath: string, gamePath?: string | null, steamPath?: string | null) => Promise<unknown>;
  installDotnet9Desktop: () => Promise<unknown>;
  onDotnetInstallProgress: (callback: (payload: unknown) => void) => UnsubscribeFn;
  onWorkerProgress: (callback: (payload: unknown) => void) => UnsubscribeFn;
  onUpdateProgress: (callback: (payload: unknown) => void) => UnsubscribeFn;
}

declare global {
  interface Window {
    api: BeepBridgeApi;
  }
}
