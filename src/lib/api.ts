import type {
  AppearanceTheme,
  AuthStatus,
  Category,
  DashboardPayload,
  GridDensity,
  IconType,
  LauncherApp,
  LauncherSettings,
} from '../types';
import {
  decryptJson,
  encryptJson,
  generateDataEncryptionKey,
  hashSecret,
  unwrapDek,
  verifySecret,
  wrapDek,
  type EncryptedPayload,
  type WrappedDek,
} from './vaultCrypto';

export const DEFAULT_BRAND_LOGO =
  'https://i.ibb.co/8Dp46NRW/asset-17964221518582sebzodpu.jpg';

export const DEFAULT_SETTINGS: LauncherSettings = {
  // Controls inactivity auto-exit timer for the Hidden Vault only (minutes; 0 = manual only)
  autoLockMinutes: 5,
  appearance: 'obsidian',
  gridDensity: 'comfortable',
  brandLogo: DEFAULT_BRAND_LOGO,
};

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

interface LegacySecurityMetaRecord {
  id: 'security';
  passwordHash: string;
  vaultKeyphraseHash: string | null;
  wrappedDek: WrappedDek;
  brandLogo: string;
  appearance: AppearanceTheme;
}

interface VaultSecurityRecord {
  id: 'vault_security';
  vaultPasswordHash: string;
  wrappedVaultDek: WrappedDek;
  brandLogo: string;
  appearance: AppearanceTheme;
}

interface LegacyMigratedRecord {
  id: 'legacy_migrated';
  migratedAt: string;
}

type MetaRecord = LegacySecurityMetaRecord | VaultSecurityRecord | LegacyMigratedRecord;

interface VisibleOpenRecord {
  id: 'visible_open';
  data: VisibleVaultData;
}

interface EncryptedVaultRecord {
  id: 'visible' | 'hidden' | 'hidden_v2';
  payload: EncryptedPayload;
}

interface VisibleVaultData {
  apps: LauncherApp[];
  categories: Category[];
  settings: LauncherSettings;
}

interface HiddenVaultData {
  apps: LauncherApp[];
}

const DB_NAME = 'yosi-hq-db';
const DB_VERSION = 1;
const STORE_META = 'meta';
const STORE_VAULT = 'vault';

// Held strictly in JS memory so refreshing/reopening always returns to the open main page
// and keeps the Hidden Vault locked until its unique password is entered.
let activeVaultDek: CryptoKey | null = null;
let unauthorizedHandler: (() => void) | null = null;

// Rate-limit tracking for explicit password changes / migrations
let failedAttempts = 0;
let lockUntilMs = 0;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

export function clearSessionToken() {
  activeVaultDek = null;
}

export function isVaultUnlockedNow(): boolean {
  return Boolean(activeVaultDek);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_VAULT)) {
        db.createObjectStore(STORE_VAULT, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open local database.'));
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}

async function idbPut<T>(storeName: string, value: T): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Failed to save to local database.'));
    };
  });
}

async function requestPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      await navigator.storage.persist();
    }
  } catch {
    // Non-fatal if browser ignores persistence hint
  }
}

function requireVaultDek(): CryptoKey {
  if (!activeVaultDek) {
    throw new ApiError('Hidden Vault is locked. Search your vault password to unlock it.', 403);
  }
  return activeVaultDek;
}

function checkAttemptThrottle() {
  if (Date.now() < lockUntilMs) {
    const secs = Math.max(1, Math.ceil((lockUntilMs - Date.now()) / 1000));
    throw new ApiError(`Too many failed attempts. Please wait ${secs}s and try again.`, 429);
  }
}

function recordFailedAttempt() {
  failedAttempts += 1;
  if (failedAttempts >= 6) {
    lockUntilMs = Date.now() + 30_000;
  }
}

function resetFailedAttempts() {
  failedAttempts = 0;
  lockUntilMs = 0;
}

function sanitizeHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const str = parsed.toString();
    if (str.length < 8 || str.length > 2048) return null;
    return str;
  } catch {
    return null;
  }
}

function sanitizeIconInput(
  iconType: unknown,
  iconValue: unknown
): { iconType: IconType; iconValue: string } {
  const type: IconType =
    iconType === 'upload' || iconType === 'monogram' || iconType === 'favicon'
      ? iconType
      : 'favicon';
  const rawVal = typeof iconValue === 'string' ? iconValue.trim() : '';

  if (rawVal.length > 1_600_000) {
    throw new ApiError('Icon image is too large.', 400);
  }

  if (type === 'upload') {
    const isDataUrl = /^data:(image\/(?:png|jpeg|webp|gif));base64,[A-Za-z0-9+/=]+$/.test(rawVal);
    if (isDataUrl || sanitizeHttpUrl(rawVal)) {
      return { iconType: 'upload', iconValue: rawVal };
    }
    return { iconType: 'monogram', iconValue: '#4C8BF5' };
  }

  if (type === 'favicon') {
    const isFaviconData =
      /^data:(image\/(?:png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon));base64,[A-Za-z0-9+/=]+$/.test(
        rawVal
      );
    if (isFaviconData || /^#[0-9a-fA-F]{6}$/.test(rawVal)) {
      return { iconType: 'favicon', iconValue: rawVal };
    }
    return { iconType: 'favicon', iconValue: '#4C8BF5' };
  }

  if (/^#[0-9a-fA-F]{6}$/.test(rawVal)) {
    return { iconType: 'monogram', iconValue: rawVal };
  }
  return { iconType: 'monogram', iconValue: '#4C8BF5' };
}

function sanitizeBrandLogo(val: unknown): string {
  if (typeof val !== 'string') return DEFAULT_BRAND_LOGO;
  const trimmed = val.trim();
  if (trimmed === '') return '';
  if (trimmed.length > 1_600_000) {
    throw new ApiError('Logo image is too large.', 400);
  }
  if (/^data:(image\/(?:png|jpeg|webp|gif));base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return trimmed;
  }
  const url = sanitizeHttpUrl(trimmed);
  if (!url) {
    throw new ApiError('Brand logo must be a valid image URL or uploaded image.', 400);
  }
  return url;
}

function buildStarterVisibleData(): VisibleVaultData {
  const now = new Date().toISOString();
  const catAgencyId = crypto.randomUUID();
  const catMediaId = crypto.randomUUID();
  const catAiId = crypto.randomUUID();

  const categories: Category[] = [
    { id: catAgencyId, name: 'Agency', sortOrder: 0, createdAt: now },
    { id: catMediaId, name: 'Media', sortOrder: 1, createdAt: now },
    { id: catAiId, name: 'AI Tools', sortOrder: 2, createdAt: now },
  ];

  const starterRaw = [
    {
      name: 'Outreach Engine Pro',
      url: 'https://crm.ridgewebstudio.com',
      categoryId: catAgencyId,
      description: 'Client outreach and studio CRM workspace',
      isPinned: true,
      iconValue: '#3B82F6',
    },
    {
      name: 'Ridge Command Center',
      url: 'https://ridge-command-center.ridgewebstudio.com',
      categoryId: catAgencyId,
      description: 'Central operations portal for Ridge Creative',
      isPinned: true,
      iconValue: '#6366F1',
    },
    {
      name: 'Lead Excel',
      url: 'https://lead-excel.pages.dev/',
      categoryId: catAgencyId,
      description: 'Lead sheets and prospect data utility',
      isPinned: false,
      iconValue: '#10B981',
    },
    {
      name: 'YouTube',
      url: 'https://youtube.com',
      categoryId: catMediaId,
      description: 'Video streaming and creator channels',
      isPinned: false,
      iconValue: '#EF4444',
    },
    {
      name: 'Instagram',
      url: 'https://instagram.com',
      categoryId: catMediaId,
      description: 'Visual feed and direct messages',
      isPinned: false,
      iconValue: '#EC4899',
    },
    {
      name: 'Gemini',
      url: 'https://gemini.google.com',
      categoryId: catAiId,
      description: 'Google Gemini workspace',
      isPinned: true,
      iconValue: '#4C8BF5',
    },
    {
      name: 'DeepSeek',
      url: 'https://chat.deepseek.com',
      categoryId: catAiId,
      description: 'DeepSeek reasoning assistant',
      isPinned: false,
      iconValue: '#38BDF8',
    },
    {
      name: 'ChatGPT',
      url: 'https://chatgpt.com',
      categoryId: catAiId,
      description: 'OpenAI ChatGPT workspace',
      isPinned: false,
      iconValue: '#14B8A6',
    },
  ];

  const apps: LauncherApp[] = starterRaw.map((item, idx) => ({
    id: crypto.randomUUID(),
    name: item.name,
    url: item.url,
    iconType: 'favicon',
    iconValue: item.iconValue,
    categoryId: item.categoryId,
    description: item.description,
    isPinned: item.isPinned,
    requirePassword: false,
    isHidden: false,
    sortOrder: idx,
    createdAt: now,
    updatedAt: now,
  }));

  return {
    apps,
    categories,
    settings: { ...DEFAULT_SETTINGS },
  };
}

async function readVisibleData(): Promise<VisibleVaultData> {
  const rec = await idbGet<VisibleOpenRecord>(STORE_VAULT, 'visible_open');
  if (!rec?.data) {
    const starter = buildStarterVisibleData();
    await writeVisibleData(starter);
    return starter;
  }
  return rec.data;
}

async function writeVisibleData(data: VisibleVaultData): Promise<void> {
  await idbPut<VisibleOpenRecord>(STORE_VAULT, { id: 'visible_open', data });
}

async function readHiddenData(vaultDek: CryptoKey): Promise<HiddenVaultData> {
  const rec = await idbGet<EncryptedVaultRecord>(STORE_VAULT, 'hidden_v2');
  if (!rec) {
    const initial: HiddenVaultData = { apps: [] };
    await writeHiddenData(vaultDek, initial);
    return initial;
  }
  return decryptJson<HiddenVaultData>(vaultDek, rec.payload);
}

async function writeHiddenData(vaultDek: CryptoKey, data: HiddenVaultData): Promise<void> {
  const payload = await encryptJson(vaultDek, data);
  await idbPut<EncryptedVaultRecord>(STORE_VAULT, { id: 'hidden_v2', payload });
}

async function checkHasLegacyData(): Promise<boolean> {
  const [legacySec, migrated] = await Promise.all([
    idbGet<LegacySecurityMetaRecord>(STORE_META, 'security'),
    idbGet<LegacyMigratedRecord>(STORE_META, 'legacy_migrated'),
  ]);
  return Boolean(legacySec?.passwordHash && !migrated);
}

function sortApps(list: LauncherApp[]): LauncherApp[] {
  return [...list].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)
  );
}

export const api = {
  getAuthStatus: async (): Promise<AuthStatus> => {
    const [visible, hasLegacyData] = await Promise.all([
      readVisibleData(),
      checkHasLegacyData(),
    ]);
    return {
      initialized: true,
      authenticated: true,
      envManaged: false,
      hasLegacyData,
      brandLogo: visible.settings.brandLogo,
      appearance: visible.settings.appearance,
    };
  },

  setVaultKeyphrase: async (
    newPassword: string,
    currentVaultPassword?: string
  ): Promise<{ hasVaultKeyphrase: boolean }> => {
    const trimmed = newPassword.trim();
    if (trimmed.length < 4 || trimmed.length > 128) {
      throw new ApiError('Hidden Vault password must be between 4 and 128 characters.', 400);
    }

    await requestPersistentStorage();
    const existing = await idbGet<VaultSecurityRecord>(STORE_META, 'vault_security');

    if (existing?.vaultPasswordHash) {
      checkAttemptThrottle();
      const cur = (currentVaultPassword || '').trim();
      if (!cur || !(await verifySecret(cur, existing.vaultPasswordHash))) {
        recordFailedAttempt();
        throw new ApiError('Current Hidden Vault password is incorrect.', 401);
      }

      let vaultDek: CryptoKey;
      try {
        vaultDek = await unwrapDek(existing.wrappedVaultDek, cur);
      } catch {
        recordFailedAttempt();
        throw new ApiError('Current Hidden Vault password is incorrect.', 401);
      }

      resetFailedAttempts();
      const nextHash = await hashSecret(trimmed);
      const nextWrapped = await wrapDek(vaultDek, trimmed);

      await idbPut<MetaRecord>(STORE_META, {
        ...existing,
        vaultPasswordHash: nextHash,
        wrappedVaultDek: nextWrapped,
      });

      activeVaultDek = vaultDek;
      return { hasVaultKeyphrase: true };
    }

    const visible = await readVisibleData();
    const vaultDek = await generateDataEncryptionKey();
    const nextHash = await hashSecret(trimmed);
    const wrappedVaultDek = await wrapDek(vaultDek, trimmed);

    await writeHiddenData(vaultDek, { apps: [] });
    await idbPut<MetaRecord>(STORE_META, {
      id: 'vault_security',
      vaultPasswordHash: nextHash,
      wrappedVaultDek,
      brandLogo: visible.settings.brandLogo,
      appearance: visible.settings.appearance,
    });

    activeVaultDek = vaultDek;
    resetFailedAttempts();
    return { hasVaultKeyphrase: true };
  },

  // Directly verifies the unique vault password entered in the search bar and unlocks the vault.
  // Returns null when the input is simply a normal search term so nothing about the vault leaks.
  unlockVaultByPassword: async (
    rawPassword: string
  ): Promise<{ apps: LauncherApp[] } | null> => {
    const trimmed = rawPassword.trim();
    if (!trimmed) return null;

    const sec = await idbGet<VaultSecurityRecord>(STORE_META, 'vault_security');
    if (!sec?.vaultPasswordHash) return null;

    const matched = await verifySecret(trimmed, sec.vaultPasswordHash);
    if (!matched) return null;

    try {
      const vaultDek = await unwrapDek(sec.wrappedVaultDek, trimmed);
      activeVaultDek = vaultDek;
      resetFailedAttempts();
      const hidden = await readHiddenData(vaultDek);
      return { apps: sortApps(hidden.apps) };
    } catch {
      return null;
    }
  },

  // Strict unlock helper used when saving a hidden app from the main page while vault is locked.
  unlockVaultStrict: async (rawPassword: string): Promise<{ apps: LauncherApp[] }> => {
    checkAttemptThrottle();
    const trimmed = rawPassword.trim();
    if (!trimmed) {
      throw new ApiError('Enter your Hidden Vault password.', 400);
    }

    const result = await api.unlockVaultByPassword(trimmed);
    if (!result) {
      recordFailedAttempt();
      throw new ApiError('Incorrect Hidden Vault password.', 401);
    }
    return result;
  },

  lockVault: async (): Promise<{ ok: boolean }> => {
    activeVaultDek = null;
    return { ok: true };
  },

  getVaultApps: async (): Promise<{ apps: LauncherApp[] }> => {
    const vaultDek = requireVaultDek();
    const hidden = await readHiddenData(vaultDek);
    return { apps: sortApps(hidden.apps) };
  },

  // Allows users upgrading from the previous master-password version to recover saved apps
  // without forcing a first-wall password screen on everyone.
  migrateLegacyData: async (
    oldMasterPassword: string,
    newVaultPassword?: string
  ): Promise<DashboardPayload> => {
    checkAttemptThrottle();
    const legacySec = await idbGet<LegacySecurityMetaRecord>(STORE_META, 'security');
    if (!legacySec?.passwordHash) {
      throw new ApiError('No previous master-password data found.', 404);
    }

    if (!oldMasterPassword || !(await verifySecret(oldMasterPassword, legacySec.passwordHash))) {
      recordFailedAttempt();
      throw new ApiError('Previous master password is incorrect.', 401);
    }

    let legacyDek: CryptoKey;
    try {
      legacyDek = await unwrapDek(legacySec.wrappedDek, oldMasterPassword);
    } catch {
      recordFailedAttempt();
      throw new ApiError('Previous master password is incorrect.', 401);
    }

    resetFailedAttempts();
    const [legacyVisibleRec, legacyHiddenRec] = await Promise.all([
      idbGet<EncryptedVaultRecord>(STORE_VAULT, 'visible'),
      idbGet<EncryptedVaultRecord>(STORE_VAULT, 'hidden'),
    ]);

    const currentVisible = await readVisibleData();
    let nextVisible = currentVisible;
    if (legacyVisibleRec) {
      const decVisible = await decryptJson<VisibleVaultData>(legacyDek, legacyVisibleRec.payload);
      nextVisible = {
        apps: decVisible.apps.map((a) => ({ ...a, requirePassword: false, isHidden: false })),
        categories: decVisible.categories,
        settings: {
          ...DEFAULT_SETTINGS,
          ...decVisible.settings,
          autoLockMinutes: DEFAULT_SETTINGS.autoLockMinutes,
        },
      };
      await writeVisibleData(nextVisible);
    }

    let hasVaultKeyphrase = Boolean(
      (await idbGet<VaultSecurityRecord>(STORE_META, 'vault_security'))?.vaultPasswordHash
    );

    if (legacyHiddenRec) {
      const decHidden = await decryptJson<HiddenVaultData>(legacyDek, legacyHiddenRec.payload);
      if (decHidden.apps.length > 0) {
        const candidatePass = (newVaultPassword || '').trim();
        if (!activeVaultDek) {
          if (!hasVaultKeyphrase) {
            const secret = candidatePass.length >= 4 ? candidatePass : oldMasterPassword;
            await api.setVaultKeyphrase(secret);
            hasVaultKeyphrase = true;
          } else if (candidatePass) {
            await api.unlockVaultStrict(candidatePass);
          } else {
            throw new ApiError(
              'Enter your current Hidden Vault password to import legacy hidden apps.',
              400
            );
          }
        }
        const existingHidden = await readHiddenData(activeVaultDek!);
        const existingIds = new Set(existingHidden.apps.map((a) => a.id));
        const merged = [
          ...existingHidden.apps,
          ...decHidden.apps.filter((a) => !existingIds.has(a.id)),
        ];
        await writeHiddenData(activeVaultDek!, { apps: merged });
      }
    }

    await idbPut<MetaRecord>(STORE_META, {
      id: 'legacy_migrated',
      migratedAt: new Date().toISOString(),
    });

    return {
      apps: sortApps(nextVisible.apps),
      categories: [...nextVisible.categories].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
      ),
      settings: nextVisible.settings,
      hasVaultKeyphrase,
      hasLegacyData: false,
    };
  },

  getDashboard: async (): Promise<DashboardPayload> => {
    await requestPersistentStorage();
    const [visible, vaultSec, hasLegacyData] = await Promise.all([
      readVisibleData(),
      idbGet<VaultSecurityRecord>(STORE_META, 'vault_security'),
      checkHasLegacyData(),
    ]);

    return {
      apps: sortApps(visible.apps),
      categories: [...visible.categories].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
      ),
      settings: visible.settings,
      hasVaultKeyphrase: Boolean(vaultSec?.vaultPasswordHash),
      hasLegacyData,
    };
  },

  fetchFavicon: async (url: string): Promise<{ iconDataUrl: string | null }> => {
    const safeUrl = sanitizeHttpUrl(url);
    if (!safeUrl) return { iconDataUrl: null };
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`/api/favicon?url=${encodeURIComponent(safeUrl)}`, {
        signal: controller.signal,
      });
      window.clearTimeout(timer);
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) return { iconDataUrl: null };
      const data = (await res.json().catch(() => ({}))) as { iconDataUrl?: string | null };
      return { iconDataUrl: data.iconDataUrl ?? null };
    } catch {
      return { iconDataUrl: null };
    }
  },

  createApp: async (payload: {
    name: string;
    url: string;
    iconType: IconType;
    iconValue: string;
    categoryId: string | null;
    description: string;
    isPinned: boolean;
    requirePassword?: boolean;
    isHidden?: boolean;
  }): Promise<{ app: LauncherApp }> => {
    const name = payload.name.trim();
    if (!name || name.length > 80) {
      throw new ApiError('Application name must be between 1 and 80 characters.', 400);
    }
    const safeUrl = sanitizeHttpUrl(payload.url);
    if (!safeUrl) {
      throw new ApiError('Please enter a valid http:// or https:// website URL.', 400);
    }
    const description = payload.description.trim().slice(0, 240);
    const isHidden = Boolean(payload.isHidden);
    const isPinned = Boolean(payload.isPinned);

    let vaultDek: CryptoKey | null = null;
    if (isHidden) {
      vaultDek = requireVaultDek();
    }

    let { iconType, iconValue } = sanitizeIconInput(payload.iconType, payload.iconValue);
    if (iconType === 'favicon' && !iconValue.startsWith('data:image/')) {
      const { iconDataUrl } = await api.fetchFavicon(safeUrl);
      if (iconDataUrl) {
        iconValue = iconDataUrl;
      }
    }

    const visible = await readVisibleData();
    const validCatIds = new Set(visible.categories.map((c) => c.id));
    const categoryId =
      payload.categoryId && validCatIds.has(payload.categoryId) ? payload.categoryId : null;

    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    if (isHidden && vaultDek) {
      const hidden = await readHiddenData(vaultDek);
      const sortOrder = hidden.apps.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
      const app: LauncherApp = {
        id,
        name,
        url: safeUrl,
        iconType,
        iconValue,
        categoryId,
        description,
        isPinned,
        requirePassword: false,
        isHidden: true,
        sortOrder,
        createdAt: now,
        updatedAt: now,
      };
      await writeHiddenData(vaultDek, { apps: [...hidden.apps, app] });
      return { app };
    } else {
      const sortOrder = visible.apps.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
      const app: LauncherApp = {
        id,
        name,
        url: safeUrl,
        iconType,
        iconValue,
        categoryId,
        description,
        isPinned,
        requirePassword: false,
        isHidden: false,
        sortOrder,
        createdAt: now,
        updatedAt: now,
      };
      await writeVisibleData({ ...visible, apps: [...visible.apps, app] });
      return { app };
    }
  },

  updateApp: async (
    id: string,
    payload: {
      name: string;
      url: string;
      iconType: IconType;
      iconValue: string;
      categoryId: string | null;
      description: string;
      isPinned: boolean;
      requirePassword?: boolean;
      isHidden?: boolean;
      refreshFavicon?: boolean;
    }
  ): Promise<{ app: LauncherApp }> => {
    const visible = await readVisibleData();
    const visibleExisting = visible.apps.find((a) => a.id === id);

    let hidden: HiddenVaultData | null = null;
    let hiddenExisting: LauncherApp | undefined;
    if (activeVaultDek) {
      hidden = await readHiddenData(activeVaultDek);
      hiddenExisting = hidden.apps.find((a) => a.id === id);
    }

    const existing = visibleExisting || hiddenExisting;
    if (!existing) {
      if (!activeVaultDek) {
        throw new ApiError('Application not found or Hidden Vault is locked.', 404);
      }
      throw new ApiError('Application not found.', 404);
    }

    const name = payload.name.trim();
    if (!name || name.length > 80) {
      throw new ApiError('Application name must be between 1 and 80 characters.', 400);
    }
    const safeUrl = sanitizeHttpUrl(payload.url);
    if (!safeUrl) {
      throw new ApiError('Please enter a valid http:// or https:// website URL.', 400);
    }
    const description = payload.description.trim().slice(0, 240);
    const isPinned = Boolean(payload.isPinned);
    const nextHidden =
      typeof payload.isHidden === 'boolean' ? payload.isHidden : existing.isHidden;

    if ((existing.isHidden || nextHidden) && !activeVaultDek) {
      throw new ApiError('Unlock your Hidden Vault to move or edit hidden apps.', 403);
    }

    const validCatIds = new Set(visible.categories.map((c) => c.id));
    const categoryId =
      payload.categoryId && validCatIds.has(payload.categoryId) ? payload.categoryId : null;

    let { iconType, iconValue } = sanitizeIconInput(payload.iconType, payload.iconValue);
    if (
      iconType === 'favicon' &&
      !iconValue.startsWith('data:image/') &&
      payload.refreshFavicon === true
    ) {
      const { iconDataUrl } = await api.fetchFavicon(safeUrl);
      if (iconDataUrl) {
        iconValue = iconDataUrl;
      }
    }

    const updated: LauncherApp = {
      ...existing,
      name,
      url: safeUrl,
      iconType,
      iconValue,
      categoryId,
      description,
      isPinned,
      requirePassword: false,
      isHidden: nextHidden,
      updatedAt: new Date().toISOString(),
    };

    if (existing.isHidden === nextHidden) {
      if (nextHidden && activeVaultDek && hidden) {
        await writeHiddenData(activeVaultDek, {
          apps: hidden.apps.map((a) => (a.id === id ? updated : a)),
        });
      } else {
        await writeVisibleData({
          ...visible,
          apps: visible.apps.map((a) => (a.id === id ? updated : a)),
        });
      }
    } else if (nextHidden && activeVaultDek) {
      const currentHidden = hidden || (await readHiddenData(activeVaultDek));
      const nextSortOrder =
        currentHidden.apps.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
      await writeVisibleData({
        ...visible,
        apps: visible.apps.filter((a) => a.id !== id),
      });
      await writeHiddenData(activeVaultDek, {
        apps: [...currentHidden.apps, { ...updated, sortOrder: nextSortOrder }],
      });
    } else if (activeVaultDek && hidden) {
      const nextSortOrder =
        visible.apps.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
      await writeHiddenData(activeVaultDek, {
        apps: hidden.apps.filter((a) => a.id !== id),
      });
      await writeVisibleData({
        ...visible,
        apps: [...visible.apps, { ...updated, sortOrder: nextSortOrder }],
      });
    }

    return { app: updated };
  },

  togglePinApp: async (id: string): Promise<{ isPinned: boolean }> => {
    const visible = await readVisibleData();
    const visIdx = visible.apps.findIndex((a) => a.id === id);
    if (visIdx !== -1) {
      const nextPinned = !visible.apps[visIdx].isPinned;
      const nextApps = visible.apps.map((a) =>
        a.id === id ? { ...a, isPinned: nextPinned, updatedAt: new Date().toISOString() } : a
      );
      await writeVisibleData({ ...visible, apps: nextApps });
      return { isPinned: nextPinned };
    }

    const vaultDek = requireVaultDek();
    const hidden = await readHiddenData(vaultDek);
    const hidIdx = hidden.apps.findIndex((a) => a.id === id);
    if (hidIdx === -1) {
      throw new ApiError('Application not found.', 404);
    }
    const nextPinned = !hidden.apps[hidIdx].isPinned;
    const nextHiddenApps = hidden.apps.map((a) =>
      a.id === id ? { ...a, isPinned: nextPinned, updatedAt: new Date().toISOString() } : a
    );
    await writeHiddenData(vaultDek, { apps: nextHiddenApps });
    return { isPinned: nextPinned };
  },

  reorderApps: async (orderedIds: string[], scope: 'visible' | 'vault'): Promise<{ ok: boolean }> => {
    const now = new Date().toISOString();
    const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));

    if (scope === 'vault') {
      const vaultDek = requireVaultDek();
      const hidden = await readHiddenData(vaultDek);
      const nextApps = hidden.apps
        .map((a) =>
          orderMap.has(a.id) ? { ...a, sortOrder: orderMap.get(a.id)!, updatedAt: now } : a
        )
        .sort((a, b) => a.sortOrder - b.sortOrder);
      await writeHiddenData(vaultDek, { apps: nextApps });
    } else {
      const visible = await readVisibleData();
      const nextApps = visible.apps
        .map((a) =>
          orderMap.has(a.id) ? { ...a, sortOrder: orderMap.get(a.id)!, updatedAt: now } : a
        )
        .sort((a, b) => a.sortOrder - b.sortOrder);
      await writeVisibleData({ ...visible, apps: nextApps });
    }

    return { ok: true };
  },

  deleteApp: async (id: string): Promise<{ ok: boolean }> => {
    const visible = await readVisibleData();
    if (visible.apps.some((a) => a.id === id)) {
      await writeVisibleData({
        ...visible,
        apps: visible.apps.filter((a) => a.id !== id),
      });
      return { ok: true };
    }

    const vaultDek = requireVaultDek();
    const hidden = await readHiddenData(vaultDek);
    if (!hidden.apps.some((a) => a.id === id)) {
      throw new ApiError('Application not found.', 404);
    }
    await writeHiddenData(vaultDek, {
      apps: hidden.apps.filter((a) => a.id !== id),
    });
    return { ok: true };
  },

  createCategory: async (name: string): Promise<{ category: Category }> => {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 40) {
      throw new ApiError('Category name must be between 1 and 40 characters.', 400);
    }

    const visible = await readVisibleData();
    if (visible.categories.some((c) => c.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      throw new ApiError('A category with this name already exists.', 409);
    }

    const sortOrder =
      visible.categories.reduce((max, c) => Math.max(max, c.sortOrder), -1) + 1;
    const category: Category = {
      id: crypto.randomUUID(),
      name: trimmed,
      sortOrder,
      createdAt: new Date().toISOString(),
    };

    await writeVisibleData({
      ...visible,
      categories: [...visible.categories, category],
    });
    return { category };
  },

  updateCategory: async (id: string, name: string): Promise<{ categories: Category[] }> => {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 40) {
      throw new ApiError('Category name must be between 1 and 40 characters.', 400);
    }

    const visible = await readVisibleData();
    if (!visible.categories.some((c) => c.id === id)) {
      throw new ApiError('Category not found.', 404);
    }
    if (
      visible.categories.some(
        (c) => c.id !== id && c.name.trim().toLowerCase() === trimmed.toLowerCase()
      )
    ) {
      throw new ApiError('Another category with this name already exists.', 409);
    }

    const nextCategories = visible.categories.map((c) =>
      c.id === id ? { ...c, name: trimmed } : c
    );
    await writeVisibleData({ ...visible, categories: nextCategories });
    return { categories: nextCategories };
  },

  deleteCategory: async (
    id: string
  ): Promise<{
    categories: Category[];
    apps: LauncherApp[];
    vaultApps?: LauncherApp[];
  }> => {
    const visible = await readVisibleData();
    const now = new Date().toISOString();

    const nextCategories = visible.categories.filter((c) => c.id !== id);
    const nextVisibleApps = visible.apps.map((a) =>
      a.categoryId === id ? { ...a, categoryId: null, updatedAt: now } : a
    );
    await writeVisibleData({
      ...visible,
      categories: nextCategories,
      apps: nextVisibleApps,
    });

    let nextHiddenApps: LauncherApp[] | undefined;
    if (activeVaultDek) {
      const hidden = await readHiddenData(activeVaultDek);
      nextHiddenApps = hidden.apps.map((a) =>
        a.categoryId === id ? { ...a, categoryId: null, updatedAt: now } : a
      );
      await writeHiddenData(activeVaultDek, { apps: nextHiddenApps });
    }

    return {
      categories: nextCategories,
      apps: nextVisibleApps,
      vaultApps: nextHiddenApps,
    };
  },

  updateSettings: async (
    partial: Partial<LauncherSettings>
  ): Promise<{ settings: LauncherSettings }> => {
    const visible = await readVisibleData();
    const next: LauncherSettings = { ...visible.settings };

    if (
      typeof partial.autoLockMinutes === 'number' &&
      Number.isFinite(partial.autoLockMinutes)
    ) {
      next.autoLockMinutes = Math.max(0, Math.min(1440, Math.round(partial.autoLockMinutes)));
    }
    const validThemes: AppearanceTheme[] = ['obsidian', 'midnight', 'graphite', 'daylight'];
    if (partial.appearance && validThemes.includes(partial.appearance)) {
      next.appearance = partial.appearance;
    }
    const validDensities: GridDensity[] = ['comfortable', 'compact'];
    if (partial.gridDensity && validDensities.includes(partial.gridDensity)) {
      next.gridDensity = partial.gridDensity;
    }
    if (typeof partial.brandLogo === 'string') {
      next.brandLogo = sanitizeBrandLogo(partial.brandLogo);
    }

    await writeVisibleData({ ...visible, settings: next });

    const sec = await idbGet<VaultSecurityRecord>(STORE_META, 'vault_security');
    if (sec) {
      await idbPut<MetaRecord>(STORE_META, {
        ...sec,
        brandLogo: next.brandLogo,
        appearance: next.appearance,
      });
    }

    return { settings: next };
  },

  getBackup: async () => {
    const visible = await readVisibleData();
    const hiddenApps = activeVaultDek ? (await readHiddenData(activeVaultDek)).apps : [];

    return {
      version: 2,
      exportedAt: new Date().toISOString(),
      settings: visible.settings,
      categories: visible.categories,
      apps: [...visible.apps, ...hiddenApps],
    };
  },

  restoreBackup: async (backupData: unknown): Promise<DashboardPayload> => {
    const payload = backupData as {
      categories?: Array<Record<string, unknown>>;
      apps?: Array<Record<string, unknown>>;
      settings?: Record<string, unknown>;
    };

    if (!payload || !Array.isArray(payload.apps) || !Array.isArray(payload.categories)) {
      throw new ApiError('Invalid backup file format.', 400);
    }

    const vaultSec = await idbGet<VaultSecurityRecord>(STORE_META, 'vault_security');
    const hasVaultKey = Boolean(vaultSec?.vaultPasswordHash);
    const hasLegacyData = await checkHasLegacyData();
    const visible = await readVisibleData();
    const now = new Date().toISOString();

    const catIdMap = new Map<string, string>();
    const seenCatNames = new Set<string>();
    const normalizedCats: Category[] = [];

    for (let i = 0; i < Math.min(payload.categories.length, 80); i += 1) {
      const raw = payload.categories[i];
      const name = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 40) : '';
      if (!name || seenCatNames.has(name.toLowerCase())) continue;
      seenCatNames.add(name.toLowerCase());
      const nextId = crypto.randomUUID();
      if (typeof raw.id === 'string' && raw.id.trim()) {
        catIdMap.set(raw.id.trim(), nextId);
      }
      normalizedCats.push({
        id: nextId,
        name,
        sortOrder: typeof raw.sortOrder === 'number' ? Math.max(0, Math.round(raw.sortOrder)) : i,
        createdAt: now,
      });
    }

    const nextVisibleApps: LauncherApp[] = [];
    const nextHiddenApps: LauncherApp[] = [];

    for (let i = 0; i < Math.min(payload.apps.length, 300); i += 1) {
      const raw = payload.apps[i];
      const name = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 80) : '';
      const parsedUrl = sanitizeHttpUrl(raw?.url);
      if (!name || !parsedUrl) continue;

      let iconType: IconType = 'monogram';
      let iconValue = '#4C8BF5';
      try {
        ({ iconType, iconValue } = sanitizeIconInput(raw.iconType, raw.iconValue));
      } catch {
        // keep monogram fallback
      }

      const mappedCatId =
        typeof raw.categoryId === 'string' ? catIdMap.get(raw.categoryId) || null : null;
      const isHidden = Boolean(raw.isHidden);

      const app: LauncherApp = {
        id: crypto.randomUUID(),
        name,
        url: parsedUrl,
        iconType,
        iconValue,
        categoryId: mappedCatId,
        description:
          typeof raw.description === 'string' ? raw.description.trim().slice(0, 240) : '',
        isPinned: Boolean(raw.isPinned),
        requirePassword: false,
        isHidden: isHidden && Boolean(activeVaultDek),
        sortOrder: typeof raw.sortOrder === 'number' ? Math.max(0, Math.round(raw.sortOrder)) : i,
        createdAt: now,
        updatedAt: now,
      };

      if (isHidden) {
        if (activeVaultDek) {
          nextHiddenApps.push(app);
        }
      } else {
        nextVisibleApps.push(app);
      }
    }

    const nextSettings: LauncherSettings = { ...visible.settings };
    if (payload.settings && typeof payload.settings === 'object') {
      if (
        typeof payload.settings.autoLockMinutes === 'number' &&
        Number.isFinite(payload.settings.autoLockMinutes)
      ) {
        nextSettings.autoLockMinutes = Math.max(
          0,
          Math.min(1440, Math.round(payload.settings.autoLockMinutes))
        );
      }
      const validThemes: AppearanceTheme[] = ['obsidian', 'midnight', 'graphite', 'daylight'];
      if (validThemes.includes(payload.settings.appearance as AppearanceTheme)) {
        nextSettings.appearance = payload.settings.appearance as AppearanceTheme;
      }
      const validDensities: GridDensity[] = ['comfortable', 'compact'];
      if (validDensities.includes(payload.settings.gridDensity as GridDensity)) {
        nextSettings.gridDensity = payload.settings.gridDensity as GridDensity;
      }
      if (typeof payload.settings.brandLogo === 'string') {
        try {
          nextSettings.brandLogo = sanitizeBrandLogo(payload.settings.brandLogo);
        } catch {
          // keep current logo
        }
      }
    }

    await writeVisibleData({
      apps: nextVisibleApps,
      categories: normalizedCats,
      settings: nextSettings,
    });
    if (activeVaultDek) {
      await writeHiddenData(activeVaultDek, { apps: nextHiddenApps });
    }

    if (vaultSec) {
      await idbPut<MetaRecord>(STORE_META, {
        ...vaultSec,
        brandLogo: nextSettings.brandLogo,
        appearance: nextSettings.appearance,
      });
    }

    return {
      apps: nextVisibleApps,
      categories: normalizedCats,
      settings: nextSettings,
      hasVaultKeyphrase: hasVaultKey,
      hasLegacyData,
    };
  },
};

export function __notifyUnauthorizedForCompat() {
  unauthorizedHandler?.();
}
