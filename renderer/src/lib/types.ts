// Shared domain & IPC types for BEEP Kenshi Mod Manager Plus (v1.8 TS migration).
// Field semantics and naming are intentionally aligned with Plinth (`Plinth/ui/src/lib/types.ts`)
// so core mod-management concepts, Unilang integration, and feedback payloads interoperate cleanly.

export type ModSource = 'steam' | 'local' | 'workshop' | 'vanilla';
export type IssueSeverity = 'error' | 'warning' | 'info';
export type FeedbackCategory = 'bug' | 'feature' | 'translation' | 'crash' | 'question' | 'other';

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
  description?: string;
  category?: string;
  workshopId?: string;
}

export interface CategoryItem {
  id: string;
  name: string;
  color?: string;
  collapsed?: boolean;
  mods?: string[];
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
  kenshiPath?: string;
  workshopPath?: string;
  language?: string;
  theme?: string;
  proxyUrl?: string;
  categories?: CategoryItem[];
  modNotes?: Record<string, string>;
  ignoredMods?: string[];
  [key: string]: unknown;
}
