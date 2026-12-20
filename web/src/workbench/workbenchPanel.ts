import type {
  HardwarePrimitiveKind,
  SliceAxis,
  TransformMode,
  WorkbenchStyle,
} from '../types/nova';
import { ICONS } from './icons_bridge';
import {
  HologramWorkbench,
  type WorkbenchPartInfo,
  type WorkbenchTelemetry,
} from './hologramWorkbench';
import { HARDWARE_PRIMITIVES } from './proceduralModels';

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface WorkbenchPanelActions {
  onAskNovaAboutPart: (partName: string, note: string, snapshotUrl: string, mode: 'explain' | 'improve') => void;
  onStatus: (msg: string, isError?: boolean) => void;
}

export function renderWorkbenchPanel(
  container: HTMLElement,
  wb: HologramWorkbench,
  parts: WorkbenchPartInfo[],
  telemetry: WorkbenchTelemetry,
  exportStatus: string,
  actions: WorkbenchPanelActions,
  rerender: () => void,
  setExportStatus: (msg: string) => void,
): void {
  const selected = parts.find((p) => p.id === telemetry.selectedPartId) ?? null;

  const styleBtn = (style: WorkbenchStyle, label: string) =>
    `<button class="btn ${telemetry.style === style ? 'primary' : ''}" data-wb-style="${style}">${label}</button>`;
  const axisBtn = (axis: SliceAxis, label: string) =>
    `<button class="btn ${telemetry.sliceAxis === axis ? 'primary' : ''}" data-wb-axis="${axis}">${label}</button>`;
  const gizmoBtn = (mode: TransformMode, label: string) =>
    `<button class="btn ${telemetry.transformMode === mode ? 'primary' : ''}" data-wb-gizmo="${mode}">${label}</button>`;

  const primitiveBtns = HARDWARE_PRIMITIVES.map(
    (p) => `<button class="btn" data-wb-add="${p.kind}">${ICONS.plus()} ${esc(p.label)}</button>`,
  ).join('');

  const partsRows = parts
    .map(
      (p) => `
      <div class="part-row ${p.selected ? 'selected' : ''}" data-part-select="${esc(p.id)}">
        <span class="part-name" title="${esc(p.name)}">${esc(p.name)}${p.added ? ' *' : ''}</span>
        <button class="icon-btn" data-part-vis="${esc(p.id)}" title="${p.visible ? 'Hide' : 'Show'}">${p.visible ? ICONS.eye() : ICONS.eyeOff()}</button>
        <button class="icon-btn" data-part-solo="${esc(p.id)}" title="Solo part">S</button>
        ${p.added ? `<button class="icon-btn danger" data-part-del="${esc(p.id)}" title="Delete added part">${ICONS.trash()}</button>` : ''}
      </div>
    `,
    )
    .join('');

  const inspectorHtml = selected
    ? `
      <div class="card">
        <div class="card-title">Selected Part Inspector</div>
        <label class="field">Part Name
          <input id="wb-part-name" type="text" value="${esc(selected.name)}" />
        </label>
        <label class="field">Custom Project Note
          <textarea id="wb-part-note" rows="2" placeholder="Material, wiring, or improvement note…">${esc(selected.note)}</textarea>
        </label>
        <div class="row">
          <button class="btn primary" id="wb-ask-explain">Ask NOVA: What is this?</button>
          <button class="btn" id="wb-ask-improve">How to improve?</button>
        </div>
      </div>
    `
    : `<div class="muted-note">Click any part (or point your index finger) to inspect, rename, annotate, or transform it.</div>`;

  container.innerHTML = `
    <div class="card">
      <div class="row-between">
        <span class="card-title">3D Hologram Workbench</span>
        <span class="muted-note">${telemetry.fps} FPS · ${telemetry.partCount} parts</span>
      </div>
      <div class="muted-note">Active: <strong>${esc(telemetry.modelName)}</strong> (drag &amp; drop .glb/.gltf/.obj/.stl anywhere)</div>
      <div class="row">
        <button class="btn" id="wb-demo-laptop">Demo: Laptop</button>
        <button class="btn" id="wb-demo-cardiac">Demo: Cardiac</button>
        <label class="btn primary" style="cursor:pointer">Load 3D File
          <input id="wb-file-base" type="file" accept=".glb,.gltf,.obj,.stl" style="display:none" />
        </label>
      </div>
      <div class="row">
        <button class="btn" id="wb-reset">${ICONS.reset()} Reset View</button>
        <button class="btn primary" id="wb-export-glb">${ICONS.download()} Export Assembled .GLB</button>
      </div>
      ${exportStatus ? `<div class="muted-note" id="wb-export-status">${esc(exportStatus)}</div>` : ''}
    </div>

    <div class="card">
      <div class="card-title">Visual Style, Explode &amp; X-Ray Slicer</div>
      <div class="row">
        ${styleBtn('pbr', 'Original PBR')}
        ${styleBtn('hologram', 'Cyan Hologram')}
        ${styleBtn('wireframe', 'Wireframe')}
      </div>
      <div class="slider-line">
        <span>Explode</span>
        <input id="wb-explode" type="range" min="0" max="1" step="0.01" value="${telemetry.explode}" />
        <span id="wb-explode-val">${Math.round(telemetry.explode * 100)}%</span>
        <button class="btn" id="wb-explode-reset" style="padding:4px 8px">Collapse</button>
      </div>
      <div class="row">
        <span class="muted-note">Slice:</span>
        ${axisBtn('none', 'Off')}
        ${axisBtn('x', 'X')}
        ${axisBtn('y', 'Y')}
        ${axisBtn('z', 'Z')}
      </div>
      <div class="slider-line">
        <span>Cutaway</span>
        <input id="wb-slice-offset" type="range" min="-1" max="1" step="0.02" value="${telemetry.sliceOffset}" ${telemetry.sliceAxis === 'none' ? 'disabled' : ''} />
        <span>${Math.round(telemetry.sliceOffset * 100)}%</span>
      </div>
    </div>

    <div class="card">
      <div class="card-title">Component Assembler &amp; Gizmo</div>
      <div class="row">
        ${gizmoBtn('off', 'Off')}
        ${gizmoBtn('translate', 'Move (T)')}
        ${gizmoBtn('rotate', 'Rotate (R)')}
        ${gizmoBtn('scale', 'Scale (S)')}
      </div>
      <label class="btn" style="cursor:pointer;align-self:flex-start">${ICONS.plus()} Attach 2nd Model (.glb/.obj/.stl)
        <input id="wb-file-attach" type="file" accept=".glb,.gltf,.obj,.stl" style="display:none" />
      </label>
      <div class="row">${primitiveBtns}</div>
    </div>

    ${inspectorHtml}

    <details class="card" open>
      <summary class="row-between" style="cursor:pointer;list-style:none">
        <span class="card-title">Parts Hierarchy (${parts.length})</span>
        <span class="muted-note">* = added</span>
      </summary>
      <div style="display:flex;flex-direction:column;gap:5px;margin-top:6px;max-height:220px;overflow-y:auto">
        ${partsRows}
      </div>
    </details>
  `;

  container.querySelector('#wb-demo-laptop')?.addEventListener('click', () => {
    wb.loadDemoModel('laptop');
    setExportStatus('');
    rerender();
  });
  container.querySelector('#wb-demo-cardiac')?.addEventListener('click', () => {
    wb.loadDemoModel('cardiac');
    setExportStatus('');
    rerender();
  });
  container.querySelector('#wb-reset')?.addEventListener('click', () => {
    wb.resetAll();
    rerender();
  });

  container.querySelector<HTMLInputElement>('#wb-file-base')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      await wb.loadModelFromFile(file, false);
      actions.onStatus(`Loaded ${file.name}`);
      rerender();
    } catch (err) {
      actions.onStatus(err instanceof Error ? err.message : 'Load failed', true);
    }
  });

  container.querySelector<HTMLInputElement>('#wb-file-attach')?.addEventListener('change', async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      await wb.loadModelFromFile(file, true);
      actions.onStatus(`Attached component: ${file.name}`);
      rerender();
    } catch (err) {
      actions.onStatus(err instanceof Error ? err.message : 'Attach failed', true);
    }
  });

  container.querySelector('#wb-export-glb')?.addEventListener('click', async () => {
    setExportStatus('Exporting GLB…');
    rerender();
    try {
      const { blob, filename, bytes } = await wb.exportCombinedGlb();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      const kb = (bytes / 1024).toFixed(1);
      setExportStatus(`Exported ${filename} (${kb} KB)`);
      actions.onStatus(`Exported ${filename} (${kb} KB)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'GLB export failed';
      setExportStatus(`Error: ${msg}`);
      actions.onStatus(msg, true);
    }
    rerender();
  });

  container.querySelectorAll<HTMLButtonElement>('[data-wb-style]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wb.applyStyle(btn.dataset.wbStyle as WorkbenchStyle);
      rerender();
    });
  });

  container.querySelector('#wb-explode')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    wb.setExplode(v);
    const label = container.querySelector('#wb-explode-val');
    if (label) label.textContent = `${Math.round(v * 100)}%`;
  });

  container.querySelector('#wb-explode-reset')?.addEventListener('click', () => {
    wb.setExplode(0);
    rerender();
  });

  container.querySelectorAll<HTMLButtonElement>('[data-wb-axis]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const axis = btn.dataset.wbAxis as SliceAxis;
      wb.setSlice(axis, axis === 'none' ? 0 : telemetry.sliceOffset);
      rerender();
    });
  });

  container.querySelector('#wb-slice-offset')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value);
    wb.setSlice(telemetry.sliceAxis, v);
  });

  container.querySelectorAll<HTMLButtonElement>('[data-wb-gizmo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wb.setTransformMode(btn.dataset.wbGizmo as TransformMode);
      rerender();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-wb-add]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const added = wb.addPrimitive(btn.dataset.wbAdd as HardwarePrimitiveKind);
      actions.onStatus(`Added ${added.name}. Use Move (T) / Rotate (R) / Scale (S).`);
      rerender();
    });
  });

  container.querySelectorAll<HTMLElement>('[data-part-select]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      wb.selectPart(row.dataset.partSelect ?? null);
      rerender();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-part-vis]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wb.togglePartVisibility(btn.dataset.partVis!);
      rerender();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-part-solo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wb.soloPart(btn.dataset.partSolo!);
      rerender();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-part-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wb.deletePart(btn.dataset.partDel!);
      rerender();
    });
  });

  if (selected) {
    container.querySelector<HTMLInputElement>('#wb-part-name')?.addEventListener('change', (e) => {
      wb.renamePart(selected.id, (e.target as HTMLInputElement).value);
      rerender();
    });
    container.querySelector<HTMLTextAreaElement>('#wb-part-note')?.addEventListener('input', (e) => {
      wb.setPartNote(selected.id, (e.target as HTMLTextAreaElement).value);
    });
    container.querySelector('#wb-ask-explain')?.addEventListener('click', () => {
      const snap = wb.captureSnapshotDataUrl();
      actions.onAskNovaAboutPart(selected.name, selected.note, snap, 'explain');
    });
    container.querySelector('#wb-ask-improve')?.addEventListener('click', () => {
      const snap = wb.captureSnapshotDataUrl();
      actions.onAskNovaAboutPart(selected.name, selected.note, snap, 'improve');
    });
  }
}
