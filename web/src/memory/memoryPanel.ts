import type { MemoryItem, MemoryStore } from './memoryStore';

function esc(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export interface MemoryPanelState {
  searchQuery: string;
  draftText: string;
  editingId: string | null;
  status: string;
  items: MemoryItem[];
}

export function createMemoryPanelState(): MemoryPanelState {
  return {
    searchQuery: '',
    draftText: '',
    editingId: null,
    status: '',
    items: [],
  };
}

export function renderMemoryPanel(
  container: HTMLElement,
  store: MemoryStore,
  state: MemoryPanelState,
  onConfirmClear: (runClear: () => Promise<void>) => void,
  onNotify: (msg: string, isError?: boolean) => void,
  rerender: () => void,
): void {
  const q = state.searchQuery.toLowerCase().trim();
  const visible = q
    ? state.items.filter(
        (m) => m.text.toLowerCase().includes(q) || m.category.toLowerCase().includes(q),
      )
    : state.items;

  const rowsHtml =
    visible.length === 0
      ? `<div class="muted-note">No saved memories yet. Say "Remember that..." or add one above.</div>`
      : visible
          .map((m) =>
            state.editingId === m.id
              ? `
                <div class="card" style="padding:8px">
                  <input id="mem-edit-input" type="text" value="${esc(m.text)}" style="padding:6px 8px;border-radius:8px;border:1px solid var(--cyan);background:#0f172a;color:#f8fafc;font-size:12px" />
                  <div class="row">
                    <button class="btn primary" data-mem-save="${esc(m.id)}">Save</button>
                    <button class="btn" id="mem-edit-cancel">Cancel</button>
                  </div>
                </div>
              `
              : `
                <div class="part-row" style="cursor:default">
                  <span class="part-name">
                    ${esc(m.text)}
                    <span class="muted-note" style="display:block;font-size:10px">${esc(m.category)}</span>
                  </span>
                  <button class="icon-btn" data-mem-edit="${esc(m.id)}" title="Edit">✎</button>
                  <button class="icon-btn danger" data-mem-del="${esc(m.id)}" title="Delete">✕</button>
                </div>
              `,
          )
          .join('');

  container.innerHTML = `
    <div class="card">
      <div class="row-between">
        <span class="card-title">Long-Term Project Memory</span>
        <span class="muted-note">${state.items.length} saved</span>
      </div>
      <div class="muted-note">Stored in IndexedDB (syncs to <code>companion-win/memory.json</code>). Privacy Guard automatically blocks passwords, OTPs, API keys, and sensitive numbers.</div>
      <div class="row" style="flex-wrap:nowrap">
        <input id="mem-add-input" type="text" value="${esc(state.draftText)}" placeholder="Remember that my cardiac prototype uses ESP32…" style="flex:1;padding:8px 10px;border-radius:10px;border:1px solid rgba(255,255,255,0.14);background:#0f172a;color:#f8fafc;font-size:12px" />
        <button class="btn primary" id="mem-add-btn">Save</button>
      </div>
      <input id="mem-search" type="search" value="${esc(state.searchQuery)}" placeholder="Search memories…" style="padding:7px 10px;border-radius:10px;border:1px solid rgba(255,255,255,0.12);background:#0f172a;color:#f8fafc;font-size:12px" />
      <div class="row">
        <button class="btn" id="mem-sync-win">Sync to Laptop</button>
        <button class="btn danger" id="mem-clear-all" ${state.items.length === 0 ? 'disabled' : ''}>Clear All</button>
      </div>
      ${state.status ? `<div class="muted-note">${esc(state.status)}</div>` : ''}
    </div>
    <div class="card" style="gap:6px">${rowsHtml}</div>
  `;

  container.querySelector('#mem-search')?.addEventListener('input', (e) => {
    state.searchQuery = (e.target as HTMLInputElement).value;
    rerender();
  });

  container.querySelector('#mem-add-btn')?.addEventListener('click', async () => {
    const inp = container.querySelector<HTMLInputElement>('#mem-add-input');
    const txt = inp?.value.trim() ?? '';
    state.draftText = txt;
    const res = await store.add(txt);
    if (!res.ok) {
      state.status = res.error ?? 'Blocked by Privacy Guard';
      onNotify(state.status, true);
      rerender();
      return;
    }
    state.draftText = '';
    state.items = await store.list();
    state.status = 'Saved to Long-Term Memory.';
    void store.syncToCompanion();
    onNotify(state.status, false);
    rerender();
  });

  container.querySelectorAll<HTMLButtonElement>('[data-mem-edit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editingId = btn.dataset.memEdit ?? null;
      rerender();
    });
  });

  container.querySelector('#mem-edit-cancel')?.addEventListener('click', () => {
    state.editingId = null;
    rerender();
  });

  container.querySelectorAll<HTMLButtonElement>('[data-mem-save]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.memSave!;
      const txt = container.querySelector<HTMLInputElement>('#mem-edit-input')?.value.trim() ?? '';
      const res = await store.update(id, txt);
      if (!res.ok) {
        state.status = res.error ?? 'Blocked by Privacy Guard';
        onNotify(state.status, true);
        rerender();
        return;
      }
      state.editingId = null;
      state.items = await store.list();
      state.status = 'Memory updated.';
      void store.syncToCompanion();
      rerender();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-mem-del]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await store.remove(btn.dataset.memDel!);
      state.items = await store.list();
      state.status = 'Memory deleted.';
      void store.syncToCompanion();
      rerender();
    });
  });

  container.querySelector('#mem-sync-win')?.addEventListener('click', async () => {
    const ok = await store.syncToCompanion();
    state.status = ok ? 'Synced to companion-win/memory.json.' : 'companion-win offline (saved in IndexedDB).';
    onNotify(state.status, !ok);
    rerender();
  });

  container.querySelector('#mem-clear-all')?.addEventListener('click', () => {
    onConfirmClear(async () => {
      await store.clear();
      state.items = [];
      state.status = 'All memories cleared.';
      void store.syncToCompanion();
      onNotify(state.status, false);
      rerender();
    });
  });
}
