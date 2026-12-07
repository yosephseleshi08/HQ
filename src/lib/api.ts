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
  autoLockMinutes: 15,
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

interface SecurityMetaRecord {
  id: 'security';
  passwordHash: string;
  vaultKeyphraseHash: string | null;
  wrappedDek: WrappedDek;
  brandLogo: string;
  appearance: AppearanceTheme;
}

interface VaultRecord {
  id: 'visible' | 'hidden';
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

// Held strictly in JS memory so refreshing/reopening always shows the Master Password lock screen
let activeDek: CryptoKey | null = null;
let vaultUnlocked = false;
let unauthorizedHandler: (() => void) | null = null;

// Client-side rate limit tracking for failed password attempts in current session
let failedAttempts = 0;
let lockUntilMs = 0;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

export function clearSessionToken() {
  activeDek = null;
  vaultUnlocked = false;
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

function requireDek(): CryptoKey {
  if (!activeDek) {
    unauthorizedHandler?.();
    throw new ApiError('Session locked. Enter your master password.', 401);
  }
  return activeDek;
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
      requirePassword: true,
      iconValue: '#3B82F6',
    },
    {
      name: 'Ridge Command Center',
      url: 'https://ridge-command-center.ridgewebstudio.com',
      categoryId: catAgencyId,
      description: 'Central operations portal for Ridge Creative',
      isPinned: true,
      requirePassword: true,
      iconValue: '#6366F1',
    },
    {
      name: 'Lead Excel',
      url: 'https://lead-excel.pages.dev/',
      categoryId: catAgencyId,
      description: 'Lead sheets and prospect data utility',
      isPinned: false,
      requirePassword: true,
      iconValue: '#10B981',
    },
    {
      name: 'YouTube',
      url: 'https://youtube.com',
      categoryId: catMediaId,
      description: 'Video streaming and creator channels',
      isPinned: false,
      requirePassword: false,
      iconValue: '#EF4444',
    },
    {
      name: 'Instagram',
      url: 'https://instagram.com',
      categoryId: catMediaId,
      description: 'Visual feed and direct messages',
      isPinned: false,
      requirePassword: false,
      iconValue: '#EC4899',
    },
    {
      name: 'Gemini',
      url: 'https://gemini.google.com',
      categoryId: catAiId,
      description: 'Google Gemini workspace',
      isPinned: true,
      requirePassword: false,
      iconValue: '#4C8BF5',
    },
    {
      name: 'DeepSeek',
      url: 'https://chat.deepseek.com',
      categoryId: catAiId,
      description: 'DeepSeek reasoning assistant',
      isPinned: false,
      requirePassword: false,
      iconValue: '#38BDF8',
    },
    {
      name: 'ChatGPT',
      url: 'https://chatgpt.com',
      categoryId: catAiId,
      description: 'OpenAI ChatGPT workspace',
      isPinned: false,
      requirePassword: false,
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
    requirePassword: item.requirePassword,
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

async function readVisibleData(dek: CryptoKey): Promise<VisibleVaultData> {
  const rec = await idbGet<VaultRecord>(STORE_VAULT, 'visible');
  if (!rec) {
    const starter = buildStarterVisibleData();
    await writeVisibleData(dek, starter);
    return starter;
  }
  return decryptJson<VisibleVaultData>(dek, rec.payload);
}

async function writeVisibleData(dek: CryptoKey, data: VisibleVaultData): Promise<void> {
  const payload = await encryptJson(dek, data);
  await idbPut<VaultRecord>(STORE_VAULT, { id: 'visible', payload });
}

async function readHiddenData(dek: CryptoKey): Promise<HiddenVaultData> {
  const rec = await idbGet<VaultRecord>(STORE_VAULT, 'hidden');
  if (!rec) {
    const initial: HiddenVaultData = { apps: [] };
    await writeHiddenData(dek, initial);
    return initial;
  }
  return decryptJson<HiddenVaultData>(dek, rec.payload);
}

async function writeHiddenData(dek: CryptoKey, data: HiddenVaultData): Promise<void> {
  const payload = await encryptJson(dek, data);
  await idbPut<VaultRecord>(STORE_VAULT, { id: 'hidden', payload });
}

export const api = {
  getAuthStatus: async (): Promise<AuthStatus> => {
    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    return {
      initialized: Boolean(sec?.passwordHash),
      authenticated: Boolean(activeDek),
      envManaged: false,
      brandLogo: sec ? sec.brandLogo : DEFAULT_BRAND_LOGO,
      appearance: sec?.appearance || DEFAULT_SETTINGS.appearance,
    };
  },

  setupMasterPassword: async (
    password: string
  ): Promise<{ settings: LauncherSettings }> => {
    if (password.length < 8 || password.length > 128) {
      throw new ApiError('Master password must be between 8 and 128 characters.', 400);
    }

    const existing = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    if (existing?.passwordHash) {
      throw new ApiError('Master password is already configured.', 409);
    }

    await requestPersistentStorage();

    const passwordHash = await hashSecret(password);
    const dek = await generateDataEncryptionKey();
    const wrappedDek = await wrapDek(dek, password);
    const starterVisible = buildStarterVisibleData();

    await writeVisibleData(dek, starterVisible);
    await writeHiddenData(dek, { apps: [] });
    await idbPut<SecurityMetaRecord>(STORE_META, {
      id: 'security',
      passwordHash,
      vaultKeyphraseHash: null,
      wrappedDek,
      brandLogo: starterVisible.settings.brandLogo,
      appearance: starterVisible.settings.appearance,
    });

    activeDek = dek;
    vaultUnlocked = false;
    resetFailedAttempts();

    return { settings: starterVisible.settings };
  },

  login: async (password: string): Promise<{ settings: LauncherSettings }> => {
    checkAttemptThrottle();
    if (!password) {
      throw new ApiError('Please enter your master password.', 400);
    }

    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    if (!sec?.passwordHash) {
      throw new ApiError('Master password has not been set up yet.', 400);
    }

    const ok = await verifySecret(password, sec.passwordHash);
    if (!ok) {
      recordFailedAttempt();
      throw new ApiError('Incorrect master password.', 401);
    }

    let dek: CryptoKey;
    try {
      dek = await unwrapDek(sec.wrappedDek, password);
    } catch {
      recordFailedAttempt();
      throw new ApiError('Incorrect master password.', 401);
    }

    resetFailedAttempts();
    await requestPersistentStorage();
    activeDek = dek;
    vaultUnlocked = false;

    const visible = await readVisibleData(dek);
    return { settings: visible.settings };
  },

  lock: async (): Promise<void> => {
    activeDek = null;
    vaultUnlocked = false;
  },

  verifyPassword: async (password: string): Promise<{ verified: boolean }> => {
    requireDek();
    checkAttemptThrottle();
    if (!password) {
      throw new ApiError('Please enter your master password.', 400);
    }

    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    if (!sec?.passwordHash || !(await verifySecret(password, sec.passwordHash))) {
      recordFailedAttempt();
      throw new ApiError('Incorrect master password.', 401);
    }

    resetFailedAttempts();
    return { verified: true };
  },

  changePassword: async (
    currentPassword: string,
    newPassword: string
  ): Promise<{ ok: boolean }> => {
    const dek = requireDek();
    checkAttemptThrottle();
    if (newPassword.length < 8 || newPassword.length > 128) {
      throw new ApiError('New master password must be between 8 and 128 characters.', 400);
    }

    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    if (!sec?.passwordHash || !(await verifySecret(currentPassword, sec.passwordHash))) {
      recordFailedAttempt();
      throw new ApiError('Current password is incorrect.', 401);
    }

    resetFailedAttempts();
    const nextHash = await hashSecret(newPassword);
    const nextWrappedDek = await wrapDek(dek, newPassword);

    await idbPut<SecurityMetaRecord>(STORE_META, {
      ...sec,
      passwordHash: nextHash,
      wrappedDek: nextWrappedDek,
    });

    return { ok: true };
  },

  setVaultKeyphrase: async (
    keyphrase: string,
    currentPassword?: string
  ): Promise<{ hasVaultKeyphrase: boolean }> => {
    requireDek();
    const trimmed = keyphrase.trim();
    if (trimmed.length < 4 || trimmed.length > 128) {
      throw new ApiError('Vault keyphrase must be between 4 and 128 characters.', 400);
    }

    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    if (!sec) {
      throw new ApiError('Master password must be set up first.', 400);
    }

    if (sec.vaultKeyphraseHash) {
      checkAttemptThrottle();
      if (!currentPassword || !(await verifySecret(currentPassword, sec.passwordHash))) {
        recordFailedAttempt();
        throw new ApiError(
          'Enter your current master password to change the Vault keyphrase.',
          401
        );
      }
      resetFailedAttempts();
    }

    const nextKeyHash = await hashSecret(trimmed);
    await idbPut<SecurityMetaRecord>(STORE_META, {
      ...sec,
      vaultKeyphraseHash: nextKeyHash,
    });

    return { hasVaultKeyphrase: true };
  },

  checkVaultKeyphrase: async (phrase: string): Promise<{ matched: boolean }> => {
    requireDek();
    const trimmed = phrase.trim();
    if (!trimmed) return { matched: false };

    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    if (!sec?.vaultKeyphraseHash) return { matched: false };

    const matched = await verifySecret(trimmed, sec.vaultKeyphraseHash);
    return { matched };
  },

  unlockVault: async (phrase: string, password: string): Promise<{ apps: LauncherApp[] }> => {
    const dek = requireDek();
    checkAttemptThrottle();
    const trimmed = phrase.trim();

    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    if (
      !sec?.vaultKeyphraseHash ||
      !trimmed ||
      !(await verifySecret(trimmed, sec.vaultKeyphraseHash))
    ) {
      recordFailedAttempt();
      throw new ApiError('Invalid vault keyphrase.', 403);
    }

    if (!password || !(await verifySecret(password, sec.passwordHash))) {
      recordFailedAttempt();
      throw new ApiError('Incorrect master password.', 401);
    }

    resetFailedAttempts();
    vaultUnlocked = true;
    const hidden = await readHiddenData(dek);
    return {
      apps: [...hidden.apps].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)
      ),
    };
  },

  lockVault: async (): Promise<{ ok: boolean }> => {
    vaultUnlocked = false;
    return { ok: true };
  },

  getVaultApps: async (): Promise<{ apps: LauncherApp[] }> => {
    const dek = requireDek();
    if (!vaultUnlocked) {
      throw new ApiError('Hidden Vault is locked.', 403);
    }
    const hidden = await readHiddenData(dek);
    return {
      apps: [...hidden.apps].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)
      ),
    };
  },

  getDashboard: async (): Promise<DashboardPayload> => {
    const dek = requireDek();
    const [visible, sec] = await Promise.all([
      readVisibleData(dek),
      idbGet<SecurityMetaRecord>(STORE_META, 'security'),
    ]);

    return {
      apps: [...visible.apps].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)
      ),
      categories: [...visible.categories].sort(
        (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
      ),
      settings: visible.settings,
      hasVaultKeyphrase: Boolean(sec?.vaultKeyphraseHash),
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
    const dek = requireDek();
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
    const requirePassword = isHidden ? false : Boolean(payload.requirePassword);

    if (isHidden) {
      const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
      if (!sec?.vaultKeyphraseHash) {
        throw new ApiError('Configure a Hidden Vault keyphrase first.', 400);
      }
    }

    let { iconType, iconValue } = sanitizeIconInput(payload.iconType, payload.iconValue);
    if (iconType === 'favicon' && !iconValue.startsWith('data:image/')) {
      const { iconDataUrl } = await api.fetchFavicon(safeUrl);
      if (iconDataUrl) {
        iconValue = iconDataUrl;
      }
    }

    const visible = await readVisibleData(dek);
    const validCatIds = new Set(visible.categories.map((c) => c.id));
    const categoryId =
      payload.categoryId && validCatIds.has(payload.categoryId) ? payload.categoryId : null;

    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    if (isHidden) {
      const hidden = await readHiddenData(dek);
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
      await writeHiddenData(dek, { apps: [...hidden.apps, app] });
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
        requirePassword,
        isHidden: false,
        sortOrder,
        createdAt: now,
        updatedAt: now,
      };
      await writeVisibleData(dek, { ...visible, apps: [...visible.apps, app] });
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
    const dek = requireDek();
    const visible = await readVisibleData(dek);
    const hidden = await readHiddenData(dek);

    const visibleExisting = visible.apps.find((a) => a.id === id);
    const hiddenExisting = hidden.apps.find((a) => a.id === id);
    const existing = visibleExisting || hiddenExisting;
    if (!existing) {
      throw new ApiError('Application not found.', 404);
    }
    if (existing.isHidden && !vaultUnlocked) {
      throw new ApiError('Hidden Vault is locked.', 403);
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
    const requirePassword = nextHidden ? false : Boolean(payload.requirePassword);

    if (nextHidden && !existing.isHidden) {
      const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
      if (!sec?.vaultKeyphraseHash) {
        throw new ApiError('Configure a Hidden Vault keyphrase first.', 400);
      }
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
      requirePassword,
      isHidden: nextHidden,
      updatedAt: new Date().toISOString(),
    };

    if (existing.isHidden === nextHidden) {
      if (nextHidden) {
        await writeHiddenData(dek, {
          apps: hidden.apps.map((a) => (a.id === id ? updated : a)),
        });
      } else {
        await writeVisibleData(dek, {
          ...visible,
          apps: visible.apps.map((a) => (a.id === id ? updated : a)),
        });
      }
    } else if (nextHidden) {
      const nextSortOrder =
        hidden.apps.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
      await writeVisibleData(dek, {
        ...visible,
        apps: visible.apps.filter((a) => a.id !== id),
      });
      await writeHiddenData(dek, {
        apps: [...hidden.apps, { ...updated, sortOrder: nextSortOrder }],
      });
    } else {
      const nextSortOrder =
        visible.apps.reduce((max, a) => Math.max(max, a.sortOrder), -1) + 1;
      await writeHiddenData(dek, {
        apps: hidden.apps.filter((a) => a.id !== id),
      });
      await writeVisibleData(dek, {
        ...visible,
        apps: [...visible.apps, { ...updated, sortOrder: nextSortOrder }],
      });
    }

    return { app: updated };
  },

  togglePinApp: async (id: string): Promise<{ isPinned: boolean }> => {
    const dek = requireDek();
    const visible = await readVisibleData(dek);
    const visIdx = visible.apps.findIndex((a) => a.id === id);
    if (visIdx !== -1) {
      const nextPinned = !visible.apps[visIdx].isPinned;
      const nextApps = visible.apps.map((a) =>
        a.id === id ? { ...a, isPinned: nextPinned, updatedAt: new Date().toISOString() } : a
      );
      await writeVisibleData(dek, { ...visible, apps: nextApps });
      return { isPinned: nextPinned };
    }

    if (!vaultUnlocked) {
      throw new ApiError('Hidden Vault is locked.', 403);
    }
    const hidden = await readHiddenData(dek);
    const hidIdx = hidden.apps.findIndex((a) => a.id === id);
    if (hidIdx === -1) {
      throw new ApiError('Application not found.', 404);
    }
    const nextPinned = !hidden.apps[hidIdx].isPinned;
    const nextHiddenApps = hidden.apps.map((a) =>
      a.id === id ? { ...a, isPinned: nextPinned, updatedAt: new Date().toISOString() } : a
    );
    await writeHiddenData(dek, { apps: nextHiddenApps });
    return { isPinned: nextPinned };
  },

  reorderApps: async (orderedIds: string[], scope: 'visible' | 'vault'): Promise<{ ok: boolean }> => {
    const dek = requireDek();
    const now = new Date().toISOString();
    const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]));

    if (scope === 'vault') {
      if (!vaultUnlocked) {
        throw new ApiError('Hidden Vault is locked.', 403);
      }
      const hidden = await readHiddenData(dek);
      const nextApps = hidden.apps
        .map((a) =>
          orderMap.has(a.id) ? { ...a, sortOrder: orderMap.get(a.id)!, updatedAt: now } : a
        )
        .sort((a, b) => a.sortOrder - b.sortOrder);
      await writeHiddenData(dek, { apps: nextApps });
    } else {
      const visible = await readVisibleData(dek);
      const nextApps = visible.apps
        .map((a) =>
          orderMap.has(a.id) ? { ...a, sortOrder: orderMap.get(a.id)!, updatedAt: now } : a
        )
        .sort((a, b) => a.sortOrder - b.sortOrder);
      await writeVisibleData(dek, { ...visible, apps: nextApps });
    }

    return { ok: true };
  },

  deleteApp: async (id: string): Promise<{ ok: boolean }> => {
    const dek = requireDek();
    const visible = await readVisibleData(dek);
    if (visible.apps.some((a) => a.id === id)) {
      await writeVisibleData(dek, {
        ...visible,
        apps: visible.apps.filter((a) => a.id !== id),
      });
      return { ok: true };
    }

    if (!vaultUnlocked) {
      throw new ApiError('Hidden Vault is locked.', 403);
    }
    const hidden = await readHiddenData(dek);
    if (!hidden.apps.some((a) => a.id === id)) {
      throw new ApiError('Application not found.', 404);
    }
    await writeHiddenData(dek, {
      apps: hidden.apps.filter((a) => a.id !== id),
    });
    return { ok: true };
  },

  createCategory: async (name: string): Promise<{ category: Category }> => {
    const dek = requireDek();
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 40) {
      throw new ApiError('Category name must be between 1 and 40 characters.', 400);
    }

    const visible = await readVisibleData(dek);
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

    await writeVisibleData(dek, {
      ...visible,
      categories: [...visible.categories, category],
    });
    return { category };
  },

  updateCategory: async (id: string, name: string): Promise<{ categories: Category[] }> => {
    const dek = requireDek();
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 40) {
      throw new ApiError('Category name must be between 1 and 40 characters.', 400);
    }

    const visible = await readVisibleData(dek);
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
    await writeVisibleData(dek, { ...visible, categories: nextCategories });
    return { categories: nextCategories };
  },

  deleteCategory: async (
    id: string
  ): Promise<{
    categories: Category[];
    apps: LauncherApp[];
    vaultApps?: LauncherApp[];
  }> => {
    const dek = requireDek();
    const visible = await readVisibleData(dek);
    const now = new Date().toISOString();

    const nextCategories = visible.categories.filter((c) => c.id !== id);
    const nextVisibleApps = visible.apps.map((a) =>
      a.categoryId === id ? { ...a, categoryId: null, updatedAt: now } : a
    );
    await writeVisibleData(dek, {
      ...visible,
      categories: nextCategories,
      apps: nextVisibleApps,
    });

    const hidden = await readHiddenData(dek);
    const nextHiddenApps = hidden.apps.map((a) =>
      a.categoryId === id ? { ...a, categoryId: null, updatedAt: now } : a
    );
    await writeHiddenData(dek, { apps: nextHiddenApps });

    return {
      categories: nextCategories,
      apps: nextVisibleApps,
      vaultApps: vaultUnlocked ? nextHiddenApps : undefined,
    };
  },

  updateSettings: async (
    partial: Partial<LauncherSettings>
  ): Promise<{ settings: LauncherSettings }> => {
    const dek = requireDek();
    const visible = await readVisibleData(dek);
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

    await writeVisibleData(dek, { ...visible, settings: next });

    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    if (sec) {
      await idbPut<SecurityMetaRecord>(STORE_META, {
        ...sec,
        brandLogo: next.brandLogo,
        appearance: next.appearance,
      });
    }

    return { settings: next };
  },

  getBackup: async () => {
    const dek = requireDek();
    const visible = await readVisibleData(dek);
    const hiddenApps = vaultUnlocked ? (await readHiddenData(dek)).apps : [];

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: visible.settings,
      categories: visible.categories,
      apps: [...visible.apps, ...hiddenApps],
    };
  },

  restoreBackup: async (backupData: unknown): Promise<DashboardPayload> => {
    const dek = requireDek();
    const payload = backupData as {
      categories?: Array<Record<string, unknown>>;
      apps?: Array<Record<string, unknown>>;
      settings?: Record<string, unknown>;
    };

    if (!payload || !Array.isArray(payload.apps) || !Array.isArray(payload.categories)) {
      throw new ApiError('Invalid backup file format.', 400);
    }

    const sec = await idbGet<SecurityMetaRecord>(STORE_META, 'security');
    const hasVaultKey = Boolean(sec?.vaultKeyphraseHash);
    const visible = await readVisibleData(dek);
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
      const isHidden = Boolean(raw.isHidden && hasVaultKey);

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
        requirePassword: isHidden ? false : Boolean(raw.requirePassword),
        isHidden,
        sortOrder: typeof raw.sortOrder === 'number' ? Math.max(0, Math.round(raw.sortOrder)) : i,
        createdAt: now,
        updatedAt: now,
      };

      if (isHidden) {
        nextHiddenApps.push(app);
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

    await writeVisibleData(dek, {
      apps: nextVisibleApps,
      categories: normalizedCats,
      settings: nextSettings,
    });
    await writeHiddenData(dek, { apps: nextHiddenApps });

    if (sec) {
      await idbPut<SecurityMetaRecord>(STORE_META, {
        ...sec,
        brandLogo: nextSettings.brandLogo,
        appearance: nextSettings.appearance,
      });
    }

    return {
      apps: nextVisibleApps,
      categories: normalizedCats,
      settings: nextSettings,
      hasVaultKeyphrase: hasVaultKey,
    };
  },
};
