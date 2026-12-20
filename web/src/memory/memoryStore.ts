import { checkMemoryPrivacy } from './privacyGuard';

export type MemoryCategory = 'preference' | 'project' | 'fact';

export interface MemoryItem {
  id: string;
  text: string;
  category: MemoryCategory;
  createdAt: number;
  updatedAt: number;
}

export type MemoryCommand =
  | { type: 'remember'; text: string }
  | { type: 'recall'; query: string }
  | { type: 'forget'; query: string }
  | { type: 'clear' }
  | null;

const DB_NAME = 'nova_os_memory_db';
const STORE_NAME = 'memories';
const FALLBACK_KEY = 'nova_os_memories_v1';

export function inferMemoryCategory(text: string): MemoryCategory {
  const t = text.toLowerCase();
  if (/(prefer|like|love|hate|favorite|always use|reply in|voice|theme|default)/.test(t)) {
    return 'preference';
  }
  if (/(project|build|app|repo|nova|cardiac|prototype|sprint|feature|deadline)/.test(t)) {
    return 'project';
  }
  return 'fact';
}

/**
 * Matches natural voice/text memory commands:
 * - "Remember that ..."
 * - "What do you remember about ...?"
 * - "Forget ..."
 * - "Clear memory"
 */
export function matchMemoryCommand(rawPrompt: string): MemoryCommand {
  const p = rawPrompt.trim();
  if (!p) return null;

  if (/^(?:nova[,:\s]+)?(?:clear\s+(?:all\s+)?memor(?:y|ies)|forget\s+everything)[.!?]*$/i.test(p)) {
    return { type: 'clear' };
  }

  const rememberMatch = p.match(/^(?:nova[,:\s]+)?remember(?:\s+that)?\s+(.+)$/i);
  if (rememberMatch) {
    return { type: 'remember', text: rememberMatch[1].replace(/[.!?]+$/, '').trim() };
  }

  const recallMatch = p.match(
    /^(?:nova[,:\s]+)?what\s+do\s+you\s+remember(?:\s+about\s+([^?]+))?\??$/i,
  );
  if (recallMatch) {
    return { type: 'recall', query: (recallMatch[1] ?? '').trim() };
  }

  const forgetMatch = p.match(/^(?:nova[,:\s]+)?forget(?:\s+about)?\s+(.+)$/i);
  if (forgetMatch) {
    return { type: 'forget', query: forgetMatch[1].replace(/[.!?]+$/, '').trim() };
  }

  return null;
}

function openMemoryDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

function readFallback(): MemoryItem[] {
  try {
    const raw = localStorage.getItem(FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MemoryItem[]) : [];
  } catch {
    return [];
  }
}

function writeFallback(items: MemoryItem[]): void {
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota issues
  }
}

export class MemoryStore {
  private cache: MemoryItem[] = [];
  private loaded = false;

  async load(): Promise<MemoryItem[]> {
    if (typeof indexedDB !== 'undefined') {
      try {
        const db = await openMemoryDb();
        const items = await new Promise<MemoryItem[]>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).getAll();
          req.onsuccess = () => resolve((req.result as MemoryItem[]) ?? []);
          req.onerror = () => reject(req.error);
        });
        db.close();
        this.cache = items.sort((a, b) => b.updatedAt - a.updatedAt);
        this.loaded = true;
        return this.cache;
      } catch {
        // Fallback below
      }
    }
    this.cache = readFallback().sort((a, b) => b.updatedAt - a.updatedAt);
    this.loaded = true;
    return this.cache;
  }

  private async persistAll(items: MemoryItem[]): Promise<void> {
    this.cache = items.sort((a, b) => b.updatedAt - a.updatedAt);
    writeFallback(this.cache);
    if (typeof indexedDB !== 'undefined') {
      try {
        const db = await openMemoryDb();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          store.clear();
          for (const item of this.cache) store.put(item);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
        db.close();
      } catch {
        // Fallback already written
      }
    }
  }

  async list(): Promise<MemoryItem[]> {
    if (!this.loaded) await this.load();
    return [...this.cache];
  }

  async add(text: string, category?: MemoryCategory): Promise<{ ok: boolean; item?: MemoryItem; error?: string }> {
    const guard = checkMemoryPrivacy(text);
    if (!guard.allowed) {
      return { ok: false, error: guard.reason };
    }
    if (!this.loaded) await this.load();
    const now = Date.now();
    const item: MemoryItem = {
      id: `mem-${now}-${Math.random().toString(36).slice(2, 6)}`,
      text: text.trim(),
      category: category ?? inferMemoryCategory(text),
      createdAt: now,
      updatedAt: now,
    };
    await this.persistAll([item, ...this.cache]);
    return { ok: true, item };
  }

  async update(id: string, text: string): Promise<{ ok: boolean; error?: string }> {
    const guard = checkMemoryPrivacy(text);
    if (!guard.allowed) {
      return { ok: false, error: guard.reason };
    }
    if (!this.loaded) await this.load();
    const next = this.cache.map((m) =>
      m.id === id ? { ...m, text: text.trim(), category: inferMemoryCategory(text), updatedAt: Date.now() } : m,
    );
    await this.persistAll(next);
    return { ok: true };
  }

  async remove(id: string): Promise<void> {
    if (!this.loaded) await this.load();
    await this.persistAll(this.cache.filter((m) => m.id !== id));
  }

  async search(query: string): Promise<MemoryItem[]> {
    if (!this.loaded) await this.load();
    const q = query.toLowerCase().trim();
    if (!q) return [...this.cache];
    return this.cache.filter(
      (m) => m.text.toLowerCase().includes(q) || m.category.toLowerCase().includes(q),
    );
  }

  async forgetMatching(query: string): Promise<number> {
    if (!this.loaded) await this.load();
    const q = query.toLowerCase().trim();
    if (!q) return 0;
    const kept = this.cache.filter((m) => !m.text.toLowerCase().includes(q));
    const removed = this.cache.length - kept.length;
    if (removed > 0) await this.persistAll(kept);
    return removed;
  }

  async replaceAll(items: MemoryItem[]): Promise<void> {
    const safe = items.filter((m) => checkMemoryPrivacy(m.text).allowed);
    await this.persistAll(safe);
  }

  async clear(): Promise<void> {
    await this.persistAll([]);
  }

  /**
   * Builds a compact prompt suffix injecting up to 8 relevant memories into context.
   */
  async buildContextSnippet(query: string): Promise<string> {
    const matches = query ? await this.search(query) : await this.list();
    const top = (matches.length > 0 ? matches : await this.list()).slice(0, 8);
    if (top.length === 0) return '';
    return `Known facts about Dudu: ${top.map((m) => m.text).join('; ')}.`;
  }

  async syncToCompanion(companionUrl = 'http://127.0.0.1:8765'): Promise<boolean> {
    try {
      const items = await this.list();
      const res = await fetch(`${companionUrl}/memory`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}
