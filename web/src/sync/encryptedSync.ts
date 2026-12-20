import type { MemoryItem } from '../memory/memoryStore';
import type { NovaSettings } from '../types/nova';

export interface NovaSyncPayload {
  schemaVersion: '1.0.0';
  exportedAt: string;
  settings: Partial<NovaSettings>;
  memories: MemoryItem[];
  contacts: Array<{ name: string; phone: string }>;
  appAllowlist: string[];
  includesApiKeys: boolean;
}

export interface NovaSyncEnvelope {
  format: 'nova-sync-aes-gcm-v1';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
}

const ITERATIONS = 150_000;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Builds a clean sync payload, stripping all API keys unless `includeApiKeys` is explicitly true.
 */
export function buildSyncPayload(options: {
  settings: NovaSettings;
  memories: MemoryItem[];
  contacts?: Array<{ name: string; phone: string }>;
  appAllowlist?: string[];
  includeApiKeys: boolean;
}): NovaSyncPayload {
  const settingsCopy: Partial<NovaSettings> = structuredClone(options.settings);
  if (!options.includeApiKeys) {
    delete settingsCopy.freeAiApiKey;
    delete settingsCopy.groqApiKey;
    delete settingsCopy.openRouterApiKey;
    delete settingsCopy.nvidiaApiKey;
  }
  return {
    schemaVersion: '1.0.0',
    exportedAt: new Date().toISOString(),
    settings: settingsCopy,
    memories: options.memories,
    contacts: options.contacts ?? [],
    appAllowlist: options.appAllowlist ?? ['VS Code', 'Chrome', 'CapCut', 'DaVinci Resolve', 'WhatsApp'],
    includesApiKeys: options.includeApiKeys,
  };
}

/**
 * Encrypts a NovaSyncPayload client-side using PBKDF2-SHA256 + AES-GCM (256-bit).
 */
export async function encryptSyncBundle(
  payload: NovaSyncPayload,
  passphrase: string,
): Promise<NovaSyncEnvelope> {
  const pass = passphrase.trim();
  if (pass.length < 6) {
    throw new Error('Passphrase must be at least 6 characters.');
  }
  const salt = new Uint8Array(new ArrayBuffer(16));
  const iv = new Uint8Array(new ArrayBuffer(12));
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const key = await deriveKey(pass, salt, ITERATIONS);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

  return {
    format: 'nova-sync-aes-gcm-v1',
    kdf: 'PBKDF2-SHA256',
    iterations: ITERATIONS,
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(cipher)),
  };
}

/**
 * Decrypts a `.nova-sync` AES-GCM envelope. Throws a clear error if passphrase is wrong or data is corrupt.
 */
export async function decryptSyncBundle(
  envelope: NovaSyncEnvelope,
  passphrase: string,
): Promise<NovaSyncPayload> {
  if (envelope?.format !== 'nova-sync-aes-gcm-v1') {
    throw new Error('Invalid .nova-sync backup format.');
  }
  const pass = passphrase.trim();
  if (!pass) {
    throw new Error('Enter the backup passphrase to decrypt.');
  }
  const salt = base64ToBytes(envelope.saltB64);
  const iv = base64ToBytes(envelope.ivB64);
  const ciphertext = base64ToBytes(envelope.ciphertextB64);
  const key = await deriveKey(pass, salt, envelope.iterations || ITERATIONS);

  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return JSON.parse(new TextDecoder().decode(plain)) as NovaSyncPayload;
  } catch {
    throw new Error('Wrong passphrase or corrupted .nova-sync backup.');
  }
}
