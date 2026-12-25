// Entry point for compiled TypeScript core modules (v1.8 TS migration).
// Exports typed ES modules, installs the Tauri 2 IPC bridge (when running under Tauri),
// and bridges globals for progressive migration of renderer/app.js.

import * as i18n from './lib/i18n';
import * as selection from './lib/selection';
import * as quickSort from './lib/quick-sort';
import * as bridge from './lib/bridge';
import * as embeddedPanel from './lib/embedded-panel';
import * as feedback from './features/feedback';
import * as zoneMap from './features/zone-map';
import * as profiles from './features/profiles';
import * as workshopImport from './features/workshop-import';
import * as aiSort from './features/ai-sort';
import * as modListIO from './features/mod-list-io';
import * as settingsUpdate from './features/settings-update';
import * as dependencyGraph from './features/dependency-graph';
import * as conflictsTab from './features/conflicts-tab';
import * as detailPanel from './features/detail-panel';
import * as modActions from './features/mod-actions';
import * as extensions from './features/extensions';
import * as healthCenter from './features/health-center';
import * as statePersist from './features/state-persist';
import * as board from './features/board';
import * as modalsUI from './features/modals-ui';
import * as workspaceShell from './features/workspace-shell';

export * from './lib/types';
export {
  i18n,
  selection,
  quickSort,
  bridge,
  embeddedPanel,
  feedback,
  zoneMap,
  profiles,
  workshopImport,
  aiSort,
  modListIO,
  settingsUpdate,
  dependencyGraph,
  conflictsTab,
  detailPanel,
  modActions,
  extensions,
  healthCenter,
  statePersist,
  board,
  modalsUI,
  workspaceShell,
};

const g = globalThis as Record<string, unknown>;
g.SUPPORTED_LOCALES = i18n.SUPPORTED_LOCALES;
g.initI18n = i18n.initI18n;
g.setLocale = i18n.setLocale;
g.t = i18n.t;
g.setFormattedStrongText = i18n.setFormattedStrongText;
g.updateDOM = i18n.updateDOM;
g.getCurrentLocale = i18n.getCurrentLocale;
if (!Object.getOwnPropertyDescriptor(globalThis, 'currentLocale')) {
  Object.defineProperty(globalThis, 'currentLocale', {
    get: () => i18n.getCurrentLocale(),
    configurable: true,
  });
}
g.BeepSelection = selection;
g.BeepQuickSort = quickSort;
g.BeepBridge = bridge;
g.BeepFeedback = feedback;
g.BeepZoneMap = zoneMap;
g.BeepProfiles = profiles;
g.BeepWorkshopImport = workshopImport;
g.BeepAiSort = aiSort;
g.BeepModListIO = modListIO;
g.BeepSettingsUpdate = settingsUpdate;
g.BeepDependencyGraph = dependencyGraph;
g.BeepConflictsTab = conflictsTab;
g.BeepDetailPanel = detailPanel;
g.BeepModActions = modActions;
g.BeepExtensions = extensions;
g.BeepHealthCenter = healthCenter;
g.BeepStatePersist = statePersist;
g.BeepBoard = board;
g.BeepModalsUI = modalsUI;
g.BeepWorkspaceShell = workspaceShell;

// Install Tauri IPC bridge & native embedded-panel fallback synchronously before app.js runs.
bridge.installTauriBridge();
