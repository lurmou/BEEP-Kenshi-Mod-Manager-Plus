// Dependency Graph Modal
// Extracted from renderer/app.js in v1.8 strict TypeScript migration.

import { t } from '../lib/i18n';
import type { ModItem } from '../lib/types';

export interface DependencyReportSummary {
  withDeps: unknown[];
  missing: unknown[];
  inactive: unknown[];
  orderIssues: unknown[];
}

export interface DependencyGraphDeps {
  getMods: () => ModItem[];
  dependencyReport: () => DependencyReportSummary;
  computeLoadOrder: () => string[];
  isActiveSlot: (mod: ModItem) => boolean;
  uniqueDeps: (mod: ModItem) => string[];
  findDepMod: (dep: string) => ModItem | undefined;
  locateFromHealth: (filename: string) => void;
  healthButton: (label: string, onClick: () => void) => HTMLButtonElement;
  enableDependenciesForDep: (dep: string) => void;
  enableAllDependencies: () => void;
  repairLoadOrder: () => void;
  updateHealthBadge: () => void;
  closeDropdowns: () => void;
}

export interface DependencyGraphController {
  open: () => void;
  close: () => void;
  render: () => void;
}

export function installDependencyGraphFeature(deps: DependencyGraphDeps): DependencyGraphController {
  const dependencyModal = document.getElementById('dependency-modal');
  const dependencyBody = document.getElementById('dependency-body');
  const dependencySummary = document.getElementById('dependency-summary');

  function open(): void {
    render();
    dependencyModal?.classList.remove('hidden');
  }

  function close(): void {
    dependencyModal?.classList.add('hidden');
  }

  function render(): void {
    if (!dependencyBody || !dependencySummary) return;
    const report = deps.dependencyReport();
    dependencySummary.textContent = t('deps.summary', {
      mods: report.withDeps.length,
      missing: report.missing.length,
      inactive: report.inactive.length,
      order: report.orderIssues.length,
    });
    dependencyBody.innerHTML = '';

    const order = deps.computeLoadOrder();
    const pos = new Map(order.map((filename, index) => [filename, index]));
    const activeWithDeps = deps
      .getMods()
      .filter(deps.isActiveSlot)
      .filter((mod) => deps.uniqueDeps(mod).length > 0)
      .sort((a, b) => (pos.get(a.filename) ?? 0) - (pos.get(b.filename) ?? 0));

    if (activeWithDeps.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'health-empty';
      empty.textContent = t('deps.empty');
      dependencyBody.appendChild(empty);
      return;
    }

    for (const mod of activeWithDeps) {
      const group = document.createElement('div');
      group.className = 'dep-group';
      const header = document.createElement('button');
      header.className = 'dep-mod';
      header.textContent = `${(pos.get(mod.filename) ?? 0) + 1}. ${mod.displayName}`;
      header.title = t('deps.locateMod');
      header.addEventListener('click', () => {
        close();
        deps.locateFromHealth(mod.filename);
      });
      group.appendChild(header);

      for (const dep of deps.uniqueDeps(mod)) {
        const depMod = deps.findDepMod(dep);
        let status: 'ok' | 'missing' | 'inactive' | 'order' = 'ok';
        if (!depMod) status = 'missing';
        else if (depMod.filename === mod.filename) status = 'ok';
        else if (!deps.isActiveSlot(depMod)) status = 'inactive';
        else if ((pos.get(depMod.filename) ?? -1) > (pos.get(mod.filename) ?? -1)) status = 'order';

        const row = document.createElement('div');
        row.className = `dep-row dep-${status}`;
        const icon = document.createElement('span');
        icon.className = 'dep-icon';
        icon.textContent =
          status === 'ok'
            ? '\u2713'
            : status === 'missing'
              ? '\u2715'
              : status === 'inactive'
                ? '\u25CB'
                : '\u2191';
        const name = document.createElement('span');
        name.className = 'dep-name';
        name.textContent = dep;
        const state = document.createElement('span');
        state.className = 'dep-state';
        state.textContent = t(`deps.status.${status}`);
        row.append(icon, name, state);

        if (status === 'inactive') {
          row.appendChild(
            deps.healthButton(t('health.enableDep'), () => {
              deps.enableDependenciesForDep(dep);
              deps.updateHealthBadge();
              render();
            }),
          );
        } else if (depMod) {
          const locate = document.createElement('button');
          locate.className = 'btn btn-small health-action';
          locate.textContent = t('deps.locate');
          locate.addEventListener('click', () => {
            close();
            deps.locateFromHealth(depMod.filename);
          });
          row.appendChild(locate);
        }
        group.appendChild(row);
      }
      dependencyBody.appendChild(group);
    }
  }

  document.getElementById('deps-enable-btn')?.addEventListener('click', () => {
    deps.enableAllDependencies();
    deps.updateHealthBadge();
    render();
  });
  document.getElementById('deps-repair-btn')?.addEventListener('click', () => {
    deps.repairLoadOrder();
    deps.updateHealthBadge();
    render();
  });
  document.getElementById('dependency-close-btn')?.addEventListener('click', close);
  document.getElementById('dependency-graph-btn')?.addEventListener('click', () => {
    deps.closeDropdowns();
    open();
  });
  dependencyModal?.addEventListener('click', (e) => {
    if (e.target === dependencyModal) close();
  });

  return { open, close, render };
}
