// Zone Map & Sector Diff modal feature module (v1.8 TS migration, Batch 3A).

import { t } from '../lib/i18n';
import type { AppConfig, BeepBridgeApi } from '../lib/types';

export interface ZoneCoord {
  zx: number;
  zy: number;
}

export interface ConflictModRef {
  filename: string;
  loadOrder: number;
}

export interface ConflictEntry {
  type: string;
  name: string;
  key: string;
  values?: unknown;
  winner: string;
  allMods: ConflictModRef[];
  zones?: ZoneCoord[];
  zonePaths?: unknown;
}

export interface ModEditItem {
  name: string;
  prop: string;
}

export interface ModEditZone {
  zx: number;
  zy: number;
  itemCount: number;
  items: ModEditItem[];
  zonePath?: string;
}

export interface PerModEditEntry {
  exterior?: ModEditZone[];
  interior?: ModEditZone[];
  extZoneCount?: number;
  intZoneCount?: number;
}

export interface ConflictDataPayload {
  modConflicts: Record<string, ConflictEntry[]>;
  perModEdits?: Record<string, PerModEditEntry>;
}

interface ZoneConflictDetail {
  key: string;
  type: string;
  name: string;
  prop: string;
  values?: unknown;
  winner: string;
}

export interface ZoneConflictGroup {
  key: string;
  zx: number;
  zy: number;
  mods: Record<string, ConflictModRef>;
  winner: string;
  details: ZoneConflictDetail[];
  zonePaths?: unknown;
}

interface SectorDiffItem {
  name: string;
  dist?: number;
  count?: number;
}

interface SectorDiffSummary {
  moved: number;
  added: number;
  removed: number;
}

interface SectorDiffResult {
  baseline?: boolean;
  summary: SectorDiffSummary;
  moved: Array<{ name: string; dist: number }>;
  added: Array<{ name: string; count: number }>;
  removed: Array<{ name: string; count: number }>;
}

interface OverlapModEntry {
  mod: string;
  kind: string;
  dist: number;
}

interface ConflictSectorDiffResult {
  baseline?: boolean;
  overlap: Array<{ name: string; mods: OverlapModEntry[] }>;
  unparsedMods?: string[];
  mods: Array<{
    mod: string;
    summary: SectorDiffSummary;
    moved: Array<{ name: string; dist: number }>;
    added: Array<{ name: string; count: number }>;
    removed: Array<{ name: string; count: number }>;
  }>;
}

export interface ZoneMapDeps {
  getConflictData: () => ConflictDataPayload | null;
  runConflictCheck: () => Promise<unknown>;
  getConfig: () => AppConfig | null;
  getMapZoomSpeed: () => number;
}

export interface ZoneMapController {
  open: (focusZone?: string) => void;
  close: () => void;
  showZoneOnMap: (zoneFile: string) => void;
}

// Aggregate LEVEL conflicts into per-zone groups. The backend pushes each
// conflict under every participating mod, and a zone can hold several
// conflicts with different winners, so the group winner must not be
// whichever conflict is processed last: it is the participating mod with
// the highest load order (the same rule the backend uses per conflict).
export function aggregateZoneConflicts(
  modConflicts: Record<string, ConflictEntry[]>,
): Record<'exterior' | 'interior', ZoneConflictGroup[]> {
  const layers: Record<'exterior' | 'interior', Record<string, ZoneConflictGroup>> = {
    exterior: {},
    interior: {},
  };
  const detailSeen: Record<string, Set<string>> = {};

  for (const conflicts of Object.values(modConflicts)) {
    for (const c of conflicts) {
      if (!c.type.startsWith('LEVEL:') || !c.zones) continue;
      const layer: 'exterior' | 'interior' = c.type === 'LEVEL:INTERIORS' ? 'interior' : 'exterior';
      const zoneMap = layers[layer];

      for (const z of c.zones) {
        const key = `${z.zx},${z.zy}`;
        if (!zoneMap[key]) {
          zoneMap[key] = {
            key: `zone.${z.zx}.${z.zy}`,
            zx: z.zx,
            zy: z.zy,
            mods: {},
            winner: c.winner,
            details: [],
          };
        }
        for (const m of c.allMods) {
          zoneMap[key].mods[m.filename] = { filename: m.filename, loadOrder: m.loadOrder };
        }
        if (c.zonePaths) zoneMap[key].zonePaths = c.zonePaths;

        const seenKey = `${layer}:${key}`;
        if (!detailSeen[seenKey]) detailSeen[seenKey] = new Set();
        const detailKey = `${c.type}|${c.name}|${c.key}`;
        if (!detailSeen[seenKey].has(detailKey)) {
          detailSeen[seenKey].add(detailKey);
          if (zoneMap[key].details.length < 50) {
            zoneMap[key].details.push({
              key: detailKey,
              type: c.type,
              name: c.name,
              prop: c.key,
              values: c.values,
              winner: c.winner,
            });
          }
        }
      }
    }
  }

  const finish = (map: Record<string, ZoneConflictGroup>): ZoneConflictGroup[] => {
    for (const group of Object.values(map)) {
      const mods = Object.values(group.mods);
      if (mods.length > 0) {
        group.winner = mods.reduce(
          (best, m) =>
            m.loadOrder > best.loadOrder ||
            (m.loadOrder === best.loadOrder && m.filename < best.filename)
              ? m
              : best,
          mods[0],
        ).filename;
      }
    }
    return Object.values(map).sort((a, b) => (a.zy !== b.zy ? a.zy - b.zy : a.zx - b.zx));
  };
  return { exterior: finish(layers.exterior), interior: finish(layers.interior) };
}

function getApi(): BeepBridgeApi | undefined {
  return (window as unknown as { api?: BeepBridgeApi }).api;
}

export function installZoneMapModal(deps: ZoneMapDeps): ZoneMapController {
  const zoneMapModal = document.getElementById('zone-map-modal');
  const zoneMapTitle = document.getElementById('zone-map-title');
  const zoneMapClose = document.getElementById('zone-map-close');
  const zoneMapContainer = document.getElementById('zone-map-container');
  const zoneMapWrapper = document.getElementById('zone-map-wrapper');
  const zoneMapImg = document.getElementById('zone-map-img') as HTMLImageElement | null;
  const zoneMapOverlays = document.getElementById('zone-map-overlays');
  const zoneSidebarList = document.getElementById('zone-sidebar-list');
  const zoneShowAllBtn = document.getElementById('zone-show-all-btn');
  const zoneLayerBtn = document.getElementById('zone-layer-btn');
  const zoneModeBtn = document.getElementById('zone-mode-btn');
  const mapBtn = document.getElementById('map-btn');

  let mapScale = 1;
  let mapDragging = false;
  let mapDragStartX = 0;
  let mapDragStartY = 0;
  let mapPanStartX = 0;
  let mapPanStartY = 0;
  let showAllZones = true;
  let selectedZoneKey: string | null = null;
  let zoneLayer: 'exterior' | 'interior' = 'exterior';
  let zoneConflicts: ZoneConflictGroup[] = [];
  const allZoneConflicts: Record<'exterior' | 'interior', ZoneConflictGroup[]> = {
    exterior: [],
    interior: [],
  };
  let mapMode: 'conflicts' | 'edits' = 'conflicts';
  let selectedEditMod: string | null = null;
  let selectedEditZoneKey: string | null = null;
  let editZoneDiff: SectorDiffResult | null = null;
  let conflictZoneDiff: ConflictSectorDiffResult | null = null;
  let allModEdits: Record<string, PerModEditEntry> = {};

  function close(): void {
    zoneMapModal?.classList.add('hidden');
  }

  function updateMapTransform(): void {
    if (!zoneMapContainer || !zoneMapImg || !zoneMapWrapper) return;
    const containerW = zoneMapContainer.clientWidth;
    const containerH = zoneMapContainer.clientHeight;
    const baseSize = Math.min(containerW, containerH);
    const imgSize = baseSize * mapScale;
    zoneMapImg.style.width = `${imgSize}px`;
    zoneMapImg.style.height = `${imgSize}px`;
    zoneMapWrapper.style.width = `${imgSize}px`;
    zoneMapWrapper.style.height = `${imgSize}px`;
  }

  function panToZone(zx: number, zy: number): void {
    if (!zoneMapImg || !zoneMapContainer) return;
    const imgW = zoneMapImg.clientWidth;
    const imgH = zoneMapImg.clientHeight;
    const containerW = zoneMapContainer.clientWidth;
    const containerH = zoneMapContainer.clientHeight;
    const zoneW = imgW / 64;
    const zoneH = imgH / 64;
    const centerX = (zx + 0.5) * zoneW - containerW / 2;
    const centerY = (zy + 0.5) * zoneH - containerH / 2;
    zoneMapContainer.scrollLeft = Math.max(0, centerX);
    zoneMapContainer.scrollTop = Math.max(0, centerY);
  }

  function makeDiffSection(
    parent: HTMLElement,
    title: string,
    items: string[],
    opts: { open?: boolean; caveat?: boolean } = {},
  ): void {
    const section = document.createElement('div');
    section.className = 'sector-diff-section';
    const head = document.createElement('div');
    head.className = 'sector-diff-head';
    if (opts.caveat) head.title = t('zoneMap.diffCaveat');
    const arrow = document.createElement('span');
    arrow.className = 'sector-diff-arrow';
    const label = document.createElement('span');
    label.textContent = title + (opts.caveat ? ' ⓘ' : '');
    head.append(arrow, label);

    const list = document.createElement('div');
    list.className = 'sector-diff-list';
    for (const it of items.slice(0, 40)) {
      const row = document.createElement('div');
      row.className = 'sector-diff-item';
      row.textContent = it;
      list.appendChild(row);
    }
    if (items.length > 40) {
      const more = document.createElement('div');
      more.className = 'sector-diff-item';
      more.style.color = '#666';
      more.textContent = t('zoneMap.andMore', { count: items.length - 40 });
      list.appendChild(more);
    }
    const expanded = Boolean(opts.open) && items.length > 0;
    if (!expanded) list.classList.add('hidden');
    arrow.textContent = items.length === 0 ? '·' : expanded ? '▾' : '▸';
    head.addEventListener('click', () => {
      if (!items.length) return;
      const collapsed = list.classList.toggle('hidden');
      arrow.textContent = collapsed ? '▸' : '▾';
    });
    section.append(head, list);
    parent.appendChild(section);
  }

  function renderSectorDiff(detail: HTMLElement, zone: ModEditZone): void {
    if (editZoneDiff === null) {
      const h = document.createElement('div');
      h.style.cssText = 'font-size:9px;color:#888;';
      h.textContent = t('zoneMap.analyzing', { x: zone.zx, y: zone.zy });
      detail.appendChild(h);
      return;
    }
    if (!editZoneDiff.baseline) {
      const h = document.createElement('div');
      h.style.cssText = 'font-size:9px;color:#888;';
      h.textContent = t('zoneMap.sectorOverride', { x: zone.zx, y: zone.zy });
      detail.appendChild(h);
      return;
    }
    const head = document.createElement('div');
    head.style.cssText = 'font-size:9px;color:#888;padding-bottom:3px;';
    head.textContent = t('zoneMap.sectorDiff', { x: zone.zx, y: zone.zy });
    detail.appendChild(head);

    const d = editZoneDiff;
    makeDiffSection(
      detail,
      t('zoneMap.diffMoved', { count: d.summary.moved }),
      d.moved.map((m) => `${m.name} — ${m.dist.toFixed(1)}u`),
      { open: true },
    );
    makeDiffSection(
      detail,
      t('zoneMap.diffAdded', { count: d.summary.added }),
      d.added.map((a) => (a.count > 1 ? `${a.name} ×${a.count}` : a.name)),
      { caveat: true },
    );
    makeDiffSection(
      detail,
      t('zoneMap.diffRemoved', { count: d.summary.removed }),
      d.removed.map((r) => (r.count > 1 ? `${r.name} ×${r.count}` : r.name)),
      { caveat: true },
    );
  }

  function renderConflictOverlap(detail: HTMLElement, zc: ZoneConflictGroup): void {
    const head = document.createElement('div');
    head.style.cssText = 'margin-top:6px;padding-top:4px;border-top:1px solid #333;font-size:9px;color:#888;';
    if (conflictZoneDiff === null) {
      head.textContent = t('zoneMap.analyzing', { x: zc.zx, y: zc.zy });
      detail.appendChild(head);
      return;
    }
    if (!conflictZoneDiff.baseline) {
      head.textContent = t('zoneMap.newSector', { x: zc.zx, y: zc.zy });
      detail.appendChild(head);
      return;
    }
    head.textContent = t('zoneMap.overlapTitle', { x: zc.zx, y: zc.zy });
    detail.appendChild(head);

    const d = conflictZoneDiff;
    const short = (f: string): string => f.replace(/\.mod$/i, '');

    if (d.overlap.length) {
      makeDiffSection(
        detail,
        t('zoneMap.collisions', { count: d.overlap.length }),
        d.overlap.map(
          (o) =>
            `${o.name} — ${o.mods
              .map((m) => short(m.mod) + (m.kind === 'moved' ? ` ${m.dist.toFixed(1)}u` : ' ✕'))
              .join(' vs ')}`,
        ),
        { open: true, caveat: true },
      );
    } else if (!(d.unparsedMods && d.unparsedMods.length)) {
      const none = document.createElement('div');
      none.className = 'sector-diff-item';
      none.style.paddingLeft = '0';
      none.textContent = t('zoneMap.noOverlap');
      detail.appendChild(none);
    }

    if (d.unparsedMods && d.unparsedMods.length) {
      const warn = document.createElement('div');
      warn.className = 'sector-diff-item';
      warn.style.paddingLeft = '0';
      warn.textContent = t('zoneMap.unparsedMods', {
        mods: d.unparsedMods.map(short).join(', '),
      });
      detail.appendChild(warn);
    }

    for (const m of d.mods) {
      const items = [
        ...m.moved.map((x) => `→ ${x.name} ${x.dist.toFixed(1)}u`),
        ...m.added.map((x) => `+ ${x.name}${x.count > 1 ? ` ×${x.count}` : ''}`),
        ...m.removed.map((x) => `− ${x.name}${x.count > 1 ? ` ×${x.count}` : ''}`),
      ];
      const total = m.summary.moved + m.summary.added + m.summary.removed;
      makeDiffSection(detail, `${short(m.mod)} · ${total}`, items, { caveat: true });
    }
  }

  function renderEditOverlays(zoneW: number, zoneH: number): void {
    if (!zoneMapOverlays || !selectedEditMod) return;
    const zones = (allModEdits[selectedEditMod] || {})[zoneLayer] || [];
    for (const z of zones) {
      const zKey = `${z.zx},${z.zy}`;
      const el = document.createElement('div');
      el.className = 'zone-map-edit';
      if (zKey === selectedEditZoneKey) el.classList.add('selected');
      el.style.left = `${z.zx * zoneW}px`;
      el.style.top = `${z.zy * zoneH}px`;
      el.style.width = `${zoneW}px`;
      el.style.height = `${zoneH}px`;

      const label = document.createElement('div');
      label.className = 'zone-map-label';
      label.textContent = z.itemCount ? `${z.zx},${z.zy} (${z.itemCount})` : `${z.zx},${z.zy}`;
      el.appendChild(label);

      el.addEventListener('click', () => selectEditZone(z.zx, z.zy));
      zoneMapOverlays.appendChild(el);
    }
  }

  function renderZoneOverlays(): void {
    if (!zoneMapOverlays || !zoneMapImg) return;
    zoneMapOverlays.innerHTML = '';
    const imgW = zoneMapImg.clientWidth;
    const imgH = zoneMapImg.clientHeight;
    if (!imgW || !imgH) return;

    const zoneW = imgW / 64;
    const zoneH = imgH / 64;

    if (mapMode === 'edits') {
      renderEditOverlays(zoneW, zoneH);
      return;
    }

    for (const zc of zoneConflicts) {
      const zcKey = `${zc.zx},${zc.zy}`;
      if (!showAllZones && zcKey !== selectedZoneKey) continue;

      const el = document.createElement('div');
      el.className = 'zone-map-highlight';
      if (zcKey === selectedZoneKey) el.classList.add('selected');
      el.style.left = `${zc.zx * zoneW}px`;
      el.style.top = `${zc.zy * zoneH}px`;
      el.style.width = `${zoneW}px`;
      el.style.height = `${zoneH}px`;

      const label = document.createElement('div');
      label.className = 'zone-map-label';
      const modCount = Object.keys(zc.mods).length;
      label.textContent = `${zc.zx},${zc.zy} (${modCount})`;
      el.appendChild(label);

      el.addEventListener('click', () => selectZone(zcKey));
      zoneMapOverlays.appendChild(el);
    }
  }

  function renderEditModSidebar(): void {
    if (!zoneSidebarList) return;
    const modFiles = Object.keys(allModEdits)
      .filter((mf) => (allModEdits[mf]?.[zoneLayer] || []).length > 0)
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

    if (modFiles.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'zone-no-conflicts';
      empty.textContent = t('zoneMap.noEdits', { layer: t(`zoneMap.${zoneLayer}`) });
      zoneSidebarList.appendChild(empty);
      return;
    }

    if (!selectedEditMod) {
      const hint = document.createElement('div');
      hint.className = 'zone-edit-hint';
      hint.textContent = t('zoneMap.selectModHint');
      zoneSidebarList.appendChild(hint);
    }

    for (const mf of modFiles) {
      const zones = allModEdits[mf]?.[zoneLayer] || [];
      const item = document.createElement('div');
      item.className = 'zone-conflict-item';
      if (mf === selectedEditMod) item.classList.add('active');

      const name = document.createElement('span');
      name.className = 'zone-conflict-name';
      name.textContent = mf.replace(/\.mod$/i, '');

      const count = document.createElement('span');
      count.className = 'zone-conflict-count';
      count.textContent = t('zoneMap.zones', { count: zones.length });

      item.append(name, count);
      item.addEventListener('click', () => selectEditMod(mf));
      zoneSidebarList.appendChild(item);

      if (mf === selectedEditMod && selectedEditZoneKey) {
        const zone = zones.find((z) => `${z.zx},${z.zy}` === selectedEditZoneKey);
        if (zone) {
          const detail = document.createElement('div');
          detail.className = 'zone-conflict-detail';

          if (zone.items.length === 0) {
            renderSectorDiff(detail, zone);
          } else {
            const head = document.createElement('div');
            head.style.cssText = 'font-size:11px;color:#9a9aa8;padding-bottom:2px;';
            head.textContent = t('zoneMap.editsInZone', { x: zone.zx, y: zone.zy, count: zone.itemCount });
            detail.appendChild(head);
            for (const it of zone.items) {
              const row = document.createElement('div');
              row.style.cssText = 'font-size:11px;color:#b8b8c4;padding:1px 0 1px 6px;';
              row.textContent = `${it.name} → ${it.prop}`;
              detail.appendChild(row);
            }
            if (zone.itemCount > zone.items.length) {
              const more = document.createElement('div');
              more.style.cssText = 'font-size:11px;color:#9a9aa8;padding:1px 0 1px 6px;';
              more.textContent = t('zoneMap.andMore', { count: zone.itemCount - zone.items.length });
              detail.appendChild(more);
            }
          }
          zoneSidebarList.appendChild(detail);
        }
      }
    }
  }

  function renderZoneSidebar(): void {
    if (!zoneSidebarList) return;
    zoneSidebarList.innerHTML = '';

    if (mapMode === 'edits') {
      renderEditModSidebar();
      return;
    }

    if (zoneConflicts.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'zone-no-conflicts';
      empty.textContent = t('zoneMap.noConflicts', { layer: t(`zoneMap.${zoneLayer}`) });
      zoneSidebarList.appendChild(empty);
      return;
    }

    const byWinner: Record<string, { filename: string; zones: ZoneConflictGroup[] }> = {};
    for (const zc of zoneConflicts) {
      const winnerName = zc.winner.replace(/\.mod$/i, '');
      if (!byWinner[winnerName]) byWinner[winnerName] = { filename: zc.winner, zones: [] };
      byWinner[winnerName].zones.push(zc);
    }

    for (const [modName, group] of Object.entries(byWinner)) {
      const modGroup = document.createElement('div');
      modGroup.className = 'zone-mod-group';

      const modHeader = document.createElement('div');
      modHeader.className = 'zone-mod-header';

      const arrow = document.createElement('span');
      arrow.className = 'zone-mod-arrow';
      arrow.textContent = '\u25BC';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = modName;

      const countSpan = document.createElement('span');
      countSpan.className = 'zone-mod-count';
      countSpan.textContent = t('zoneMap.zones', { count: group.zones.length });

      modHeader.append(arrow, nameSpan, countSpan);

      const zonesDiv = document.createElement('div');
      zonesDiv.className = 'zone-mod-zones';

      for (const zc of group.zones) {
        const zcKey = `${zc.zx},${zc.zy}`;
        const item = document.createElement('div');
        item.className = 'zone-conflict-item';
        if (zcKey === selectedZoneKey) item.classList.add('active');

        const name = document.createElement('span');
        name.className = 'zone-conflict-name';
        name.textContent = t('zoneMap.zone', { x: zc.zx, y: zc.zy });

        const count = document.createElement('span');
        count.className = 'zone-conflict-count';
        count.textContent = t('zoneMap.mods', { count: Object.keys(zc.mods).length });

        item.append(name, count);
        item.addEventListener('click', () => selectZone(zcKey));
        zonesDiv.appendChild(item);

        if (zcKey === selectedZoneKey) {
          const detail = document.createElement('div');
          detail.className = 'zone-conflict-detail';

          const modsArr = Object.values(zc.mods).sort((a, b) => a.loadOrder - b.loadOrder);
          for (const m of modsArr) {
            const row = document.createElement('div');
            row.className = 'zone-detail-mod';
            if (m.filename === zc.winner) row.classList.add('winner');
            const mName = m.filename.replace(/\.mod$/i, '');
            row.textContent = `#${m.loadOrder} ${mName}${m.filename === zc.winner ? t('zoneMap.winnerTag') : ''}`;
            detail.appendChild(row);
          }

          if (zoneLayer === 'exterior' && zc.zonePaths) {
            renderConflictOverlap(detail, zc);
          } else if (zc.details && zc.details.length > 0) {
            const detailHeader = document.createElement('div');
            detailHeader.style.cssText = 'margin-top:6px;padding-top:4px;border-top:1px solid #333;font-size:11px;color:#9a9aa8;';
            detailHeader.textContent = t('zoneMap.properties', { count: zc.details.length });
            detail.appendChild(detailHeader);

            for (const d of zc.details.slice(0, 10)) {
              const dRow = document.createElement('div');
              dRow.style.cssText = 'font-size:11px;color:#b8b8c4;padding:1px 0 1px 6px;';
              dRow.textContent = `${d.name} → ${d.prop}`;
              detail.appendChild(dRow);
            }
            if (zc.details.length > 10) {
              const more = document.createElement('div');
              more.style.cssText = 'font-size:11px;color:#9a9aa8;padding:1px 0 1px 6px;';
              more.textContent = t('zoneMap.andMore', { count: zc.details.length - 10 });
              detail.appendChild(more);
            }
          }

          zonesDiv.appendChild(detail);
        }
      }

      modHeader.addEventListener('click', () => {
        const isOpen = !zonesDiv.classList.contains('hidden');
        zonesDiv.classList.toggle('hidden');
        arrow.textContent = isOpen ? '\u25B6' : '\u25BC';
      });

      modGroup.append(modHeader, zonesDiv);
      zoneSidebarList.appendChild(modGroup);
    }
  }

  function selectZone(key: string): void {
    selectedZoneKey = key;
    conflictZoneDiff = null;
    renderZoneOverlays();
    renderZoneSidebar();

    const zc = zoneConflicts.find((z) => `${z.zx},${z.zy}` === key);
    if (zc) panToZone(zc.zx, zc.zy);

    const config = deps.getConfig();
    const gamePath = typeof config?.gamePath === 'string' ? config.gamePath : '';
    const api = getApi();
    if (zc && zoneLayer === 'exterior' && zc.zonePaths && gamePath && api) {
      const reqKey = key;
      api
        .diffSectorConflict(zc.zonePaths, gamePath, zc.zx, zc.zy)
        .then((res) => {
          if (selectedZoneKey !== reqKey) return;
          conflictZoneDiff = (res as ConflictSectorDiffResult) || { baseline: false, overlap: [], mods: [] };
          renderZoneSidebar();
        })
        .catch(() => {});
    }

    const activeItem = zoneSidebarList?.querySelector('.zone-conflict-item.active');
    if (activeItem) {
      const parentZones = activeItem.closest('.zone-mod-zones');
      if (parentZones && parentZones.classList.contains('hidden')) {
        parentZones.classList.remove('hidden');
        const arrow = parentZones.previousElementSibling?.querySelector('.zone-mod-arrow');
        if (arrow) arrow.textContent = '\u25BC';
      }
      activeItem.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function selectEditMod(mf: string): void {
    selectedEditMod = mf;
    selectedEditZoneKey = null;
    renderZoneOverlays();
    renderZoneSidebar();
    const zones = (allModEdits[mf] || {})[zoneLayer] || [];
    if (zones.length) panToZone(zones[0].zx, zones[0].zy);
  }

  function selectEditZone(zx: number, zy: number): void {
    selectedEditZoneKey = `${zx},${zy}`;
    editZoneDiff = null;
    renderZoneOverlays();
    renderZoneSidebar();
    const activeItem = zoneSidebarList?.querySelector('.zone-conflict-item.active');
    if (activeItem) activeItem.scrollIntoView({ behavior: 'smooth', block: 'center' });

    const zones = (selectedEditMod ? (allModEdits[selectedEditMod] || {})[zoneLayer] : []) || [];
    const zone = zones.find((z) => `${z.zx},${z.zy}` === selectedEditZoneKey);
    const config = deps.getConfig();
    const gamePath = typeof config?.gamePath === 'string' ? config.gamePath : '';
    const api = getApi();
    if (zone && zone.zonePath && gamePath && api) {
      const reqKey = selectedEditZoneKey;
      api
        .diffSector(zone.zonePath, gamePath, zx, zy)
        .then((res) => {
          if (selectedEditZoneKey !== reqKey) return;
          editZoneDiff = (res as SectorDiffResult) || {
            baseline: false,
            summary: { moved: 0, added: 0, removed: 0 },
            moved: [],
            added: [],
            removed: [],
          };
          renderZoneSidebar();
        })
        .catch(() => {});
    }
  }

  function open(focusZone?: string): void {
    const conflictData = deps.getConflictData();
    if (!conflictData || !zoneMapModal) return;

    const aggregated = aggregateZoneConflicts(conflictData.modConflicts);
    allZoneConflicts.exterior = aggregated.exterior;
    allZoneConflicts.interior = aggregated.interior;
    // Reset the layer before picking the visible groups: reading
    // allZoneConflicts[zoneLayer] first kept the previous session's
    // interior groups on screen while the layer button already read
    // "exterior" after a reopen.
    zoneLayer = 'exterior';
    zoneConflicts = allZoneConflicts[zoneLayer];
    allModEdits = conflictData.perModEdits || {};

    mapScale = 1;
    let focusKey: string | null = null;
    if (focusZone) {
      const m = focusZone.match(/zone\.(\d+)\.(\d+)/i);
      if (m) focusKey = `${parseInt(m[1], 10)},${parseInt(m[2], 10)}`;
    }
    selectedZoneKey = focusKey;
    showAllZones = true;
    if (zoneShowAllBtn) zoneShowAllBtn.textContent = t('zoneMap.hideAll');
    if (zoneLayerBtn) zoneLayerBtn.textContent = t('zoneMap.exterior');

    mapMode = 'conflicts';
    selectedEditMod = null;
    selectedEditZoneKey = null;
    if (zoneModeBtn) zoneModeBtn.textContent = t('zoneMap.modeEdits');
    if (zoneMapTitle) zoneMapTitle.textContent = t('zoneMap.title');
    const sidebarTitleEl = document.querySelector('#zone-map-sidebar .zone-sidebar-title');
    if (sidebarTitleEl) sidebarTitleEl.textContent = t('zoneMap.sidebarTitle');

    zoneMapModal.classList.remove('hidden');

    const init = (): void => {
      updateMapTransform();
      renderZoneOverlays();
      renderZoneSidebar();
      if (focusKey) selectZone(focusKey);
    };

    if (zoneMapImg?.complete) {
      requestAnimationFrame(init);
    } else if (zoneMapImg) {
      zoneMapImg.onload = init;
    }
  }

  function showZoneOnMap(zoneFile: string): void {
    if (!deps.getConflictData()) return;
    open(zoneFile);
  }

  zoneMapClose?.addEventListener('click', close);
  zoneMapModal?.addEventListener('click', (e) => {
    if (e.target === zoneMapModal) close();
  });

  mapBtn?.addEventListener('click', async () => {
    if (!deps.getConflictData()) {
      await deps.runConflictCheck();
    }
    if (deps.getConflictData()) open();
  });

  zoneShowAllBtn?.addEventListener('click', () => {
    showAllZones = !showAllZones;
    zoneShowAllBtn.textContent = showAllZones ? t('zoneMap.hideAll') : t('zoneMap.showAll');
    renderZoneOverlays();
  });

  zoneLayerBtn?.addEventListener('click', () => {
    zoneLayer = zoneLayer === 'exterior' ? 'interior' : 'exterior';
    zoneLayerBtn.textContent = zoneLayer === 'exterior' ? t('zoneMap.exterior') : t('zoneMap.interior');
    if (mapMode === 'edits') {
      selectedEditZoneKey = null;
    } else {
      zoneConflicts = allZoneConflicts[zoneLayer];
      selectedZoneKey = null;
    }
    renderZoneOverlays();
    renderZoneSidebar();
  });

  zoneModeBtn?.addEventListener('click', () => {
    mapMode = mapMode === 'conflicts' ? 'edits' : 'conflicts';
    zoneModeBtn.textContent = mapMode === 'conflicts' ? t('zoneMap.modeEdits') : t('zoneMap.modeConflicts');
    if (zoneMapTitle) {
      zoneMapTitle.textContent = mapMode === 'conflicts' ? t('zoneMap.title') : t('zoneMap.titleEdits');
    }
    const titleEl = document.querySelector('#zone-map-sidebar .zone-sidebar-title');
    if (titleEl) {
      titleEl.textContent =
        mapMode === 'conflicts' ? t('zoneMap.sidebarTitle') : t('zoneMap.sidebarEditsTitle');
    }
    selectedZoneKey = null;
    selectedEditMod = null;
    selectedEditZoneKey = null;
    renderZoneOverlays();
    renderZoneSidebar();
  });

  zoneMapContainer?.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const speed = deps.getMapZoomSpeed();
      const delta = e.deltaY > 0 ? -speed : speed;
      const oldScale = mapScale;
      mapScale = Math.max(0.5, Math.min(6, mapScale + delta));

      const rect = zoneMapContainer.getBoundingClientRect();
      const mx = e.clientX - rect.left + zoneMapContainer.scrollLeft;
      const my = e.clientY - rect.top + zoneMapContainer.scrollTop;
      const ratio = mapScale / oldScale;

      updateMapTransform();
      renderZoneOverlays();

      zoneMapContainer.scrollLeft = mx * ratio - (e.clientX - rect.left);
      zoneMapContainer.scrollTop = my * ratio - (e.clientY - rect.top);
    },
    { passive: false },
  );

  zoneMapContainer?.addEventListener('mousedown', (e) => {
    const target = e.target as HTMLElement | null;
    if (
      target?.classList.contains('zone-map-highlight') ||
      target?.classList.contains('zone-map-edit') ||
      target?.classList.contains('zone-map-label')
    ) {
      return;
    }
    mapDragging = true;
    mapDragStartX = e.clientX;
    mapDragStartY = e.clientY;
    mapPanStartX = zoneMapContainer.scrollLeft;
    mapPanStartY = zoneMapContainer.scrollTop;
    zoneMapContainer.classList.add('dragging');
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!mapDragging || !zoneMapContainer) return;
    zoneMapContainer.scrollLeft = mapPanStartX - (e.clientX - mapDragStartX);
    zoneMapContainer.scrollTop = mapPanStartY - (e.clientY - mapDragStartY);
  });

  document.addEventListener('mouseup', () => {
    if (mapDragging && zoneMapContainer) {
      mapDragging = false;
      zoneMapContainer.classList.remove('dragging');
    }
  });

  if (zoneMapContainer) {
    zoneMapContainer.style.overflow = 'auto';
  }

  return { open, close, showZoneOnMap };
}
