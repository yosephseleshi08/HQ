import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { hashSecret, verifySecret } from './cryptoClient';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type {
  AppearanceTheme,
  Category,
  DashboardPayload,
  GridDensity,
  IconType,
  LauncherApp,
  LauncherSettings,
} from '../types';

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

function toIsoString(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'string' && val) {
    return val;
  }
  return new Date().toISOString();
}

function isValidId(id: string): boolean {
  return id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

function sanitizeHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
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

  if (rawVal.length > 390_000) {
    throw new ApiError('Icon image is too large. Please choose a smaller image.', 400);
  }

  if (type === 'upload') {
    const isDataUrl = /^data:(image\/(?:png|jpeg|webp|gif));base64,[A-Za-z0-9+/=]+$/.test(rawVal);
    if (isDataUrl || sanitizeHttpUrl(rawVal)) {
      return { iconType: 'upload', iconValue: rawVal };
    }
    return { iconType: 'monogram', iconValue: '#4C8BF5' };
  }

  if (type === 'favicon') {
    const isDataUrl = /^data:(image\/(?:png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon));base64,[A-Za-z0-9+/=]+$/.test(
      rawVal
    );
    if (isDataUrl || /^#[0-9a-fA-F]{6}$/.test(rawVal)) {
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
  if (trimmed.length > 580_000) {
    throw new ApiError('Logo image is too large. Please choose a smaller image.', 400);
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

function mapCategoryDoc(id: string, data: Record<string, unknown>): Category {
  return {
    id,
    name: typeof data.name === 'string' ? data.name : 'Category',
    sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : 0,
    createdAt: toIsoString(data.createdAt),
  };
}

function mapAppDoc(id: string, data: Record<string, unknown>, defaultHidden: boolean): LauncherApp {
  return {
    id,
    name: typeof data.name === 'string' ? data.name : 'Untitled App',
    url: typeof data.url === 'string' ? data.url : 'https://example.com',
    iconType:
      data.iconType === 'upload' || data.iconType === 'monogram' || data.iconType === 'favicon'
        ? data.iconType
        : 'favicon',
    iconValue: typeof data.iconValue === 'string' ? data.iconValue : '#4C8BF5',
    categoryId: typeof data.categoryId === 'string' && data.categoryId ? data.categoryId : null,
    description: typeof data.description === 'string' ? data.description : '',
    isPinned: Boolean(data.isPinned),
    requirePassword: Boolean(data.requirePassword),
    isHidden: typeof data.isHidden === 'boolean' ? data.isHidden : defaultHidden,
    sortOrder: typeof data.sortOrder === 'number' ? data.sortOrder : 0,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

function mapSettingsDoc(data: Record<string, unknown> | undefined): LauncherSettings {
  if (!data) return { ...DEFAULT_SETTINGS };
  const validThemes: AppearanceTheme[] = ['obsidian', 'midnight', 'graphite', 'daylight'];
  const validDensities: GridDensity[] = ['comfortable', 'compact'];
  return {
    autoLockMinutes:
      typeof data.autoLockMinutes === 'number' && Number.isFinite(data.autoLockMinutes)
        ? Math.max(0, Math.min(1440, Math.round(data.autoLockMinutes)))
        : DEFAULT_SETTINGS.autoLockMinutes,
    appearance: validThemes.includes(data.appearance as AppearanceTheme)
      ? (data.appearance as AppearanceTheme)
      : DEFAULT_SETTINGS.appearance,
    gridDensity: validDensities.includes(data.gridDensity as GridDensity)
      ? (data.gridDensity as GridDensity)
      : DEFAULT_SETTINGS.gridDensity,
    brandLogo: typeof data.brandLogo === 'string' ? data.brandLogo : DEFAULT_BRAND_LOGO,
  };
}

function buildStarterData() {
  const catAgencyId = crypto.randomUUID();
  const catMediaId = crypto.randomUUID();
  const catAiId = crypto.randomUUID();

  const starterCategories = [
    { id: catAgencyId, name: 'Agency', sortOrder: 0 },
    { id: catMediaId, name: 'Media', sortOrder: 1 },
    { id: catAiId, name: 'AI Tools', sortOrder: 2 },
  ];

  const starterApps = [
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

  return { starterCategories, starterApps };
}

async function listCollectionCategories(uid: string): Promise<Category[]> {
  const colPath = `users/${uid}/categories`;
  try {
    const q = query(collection(db, 'users', uid, 'categories'), where('ownerId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => mapCategoryDoc(d.id, d.data()))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, colPath);
  }
}

async function listCollectionApps(uid: string, hidden: boolean): Promise<LauncherApp[]> {
  const colName = hidden ? 'vaultApps' : 'apps';
  const colPath = `users/${uid}/${colName}`;
  try {
    const q = query(collection(db, 'users', uid, colName), where('ownerId', '==', uid), limit(250));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => mapAppDoc(d.id, d.data(), hidden))
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, colPath);
  }
}

export const api = {
  getBootstrapState: async (
    uid: string
  ): Promise<{
    initialized: boolean;
    hasVaultKeyphrase: boolean;
    settings: LauncherSettings;
  }> => {
    const securityPath = `users/${uid}/config/security`;
    const settingsPath = `users/${uid}/config/settings`;
    let secSnap;
    let setSnap;
    try {
      secSnap = await getDoc(doc(db, 'users', uid, 'config', 'security'));
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, securityPath);
    }
    try {
      setSnap = await getDoc(doc(db, 'users', uid, 'config', 'settings'));
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, settingsPath);
    }

    const secData = secSnap.exists() ? secSnap.data() : undefined;
    const setData = setSnap.exists() ? setSnap.data() : undefined;

    return {
      initialized: Boolean(secData && typeof secData.passwordHash === 'string' && secData.passwordHash),
      hasVaultKeyphrase: Boolean(
        secData && typeof secData.vaultKeyphraseHash === 'string' && secData.vaultKeyphraseHash
      ),
      settings: mapSettingsDoc(setData),
    };
  },

  setupMasterPassword: async (
    uid: string,
    password: string
  ): Promise<{ settings: LauncherSettings }> => {
    if (password.length < 8 || password.length > 128) {
      throw new ApiError('Master password must be between 8 and 128 characters.', 400);
    }

    const secRef = doc(db, 'users', uid, 'config', 'security');
    const setRef = doc(db, 'users', uid, 'config', 'settings');
    let secSnap;
    let setSnap;

    try {
      secSnap = await getDoc(secRef);
      setSnap = await getDoc(setRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}/config/security`);
    }

    if (secSnap.exists() && secSnap.data()?.passwordHash) {
      throw new ApiError('Master password is already configured.', 409);
    }

    const passwordHash = await hashSecret(password);
    const batch = writeBatch(db);

    batch.set(secRef, {
      ownerId: uid,
      passwordHash,
      vaultKeyphraseHash: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const alreadySeeded = setSnap.exists() && setSnap.data()?.seeded === true;
    const currentSettings = mapSettingsDoc(setSnap.exists() ? setSnap.data() : undefined);

    if (!setSnap.exists()) {
      batch.set(setRef, {
        ownerId: uid,
        autoLockMinutes: currentSettings.autoLockMinutes,
        appearance: currentSettings.appearance,
        gridDensity: currentSettings.gridDensity,
        brandLogo: currentSettings.brandLogo,
        seeded: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (!alreadySeeded) {
      batch.update(setRef, {
        seeded: true,
        updatedAt: serverTimestamp(),
      });
    }

    if (!alreadySeeded) {
      const { starterCategories, starterApps } = buildStarterData();
      for (const cat of starterCategories) {
        const catRef = doc(db, 'users', uid, 'categories', cat.id);
        batch.set(catRef, {
          id: cat.id,
          ownerId: uid,
          name: cat.name,
          sortOrder: cat.sortOrder,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      starterApps.forEach((item, idx) => {
        const appId = crypto.randomUUID();
        const appRef = doc(db, 'users', uid, 'apps', appId);
        batch.set(appRef, {
          id: appId,
          ownerId: uid,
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
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });
    }

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${uid}/config/security`);
    }

    return { settings: currentSettings };
  },

  login: async (uid: string, password: string): Promise<{ settings: LauncherSettings }> => {
    if (!password) {
      throw new ApiError('Please enter your master password.', 400);
    }
    const secRef = doc(db, 'users', uid, 'config', 'security');
    const setRef = doc(db, 'users', uid, 'config', 'settings');
    let secSnap;
    let setSnap;
    try {
      secSnap = await getDoc(secRef);
      setSnap = await getDoc(setRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}/config/security`);
    }

    const hash = secSnap.exists() ? secSnap.data()?.passwordHash : null;
    if (typeof hash !== 'string' || !hash) {
      throw new ApiError('Master password has not been set up yet.', 400);
    }

    const ok = await verifySecret(password, hash);
    if (!ok) {
      throw new ApiError('Incorrect master password.', 401);
    }

    return {
      settings: mapSettingsDoc(setSnap.exists() ? setSnap.data() : undefined),
    };
  },

  verifyPassword: async (uid: string, password: string): Promise<{ verified: boolean }> => {
    if (!password) {
      throw new ApiError('Please enter your master password.', 400);
    }
    const secRef = doc(db, 'users', uid, 'config', 'security');
    let secSnap;
    try {
      secSnap = await getDoc(secRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}/config/security`);
    }

    const hash = secSnap.exists() ? secSnap.data()?.passwordHash : null;
    if (typeof hash !== 'string' || !(await verifySecret(password, hash))) {
      throw new ApiError('Incorrect master password.', 401);
    }
    return { verified: true };
  },

  changePassword: async (
    uid: string,
    currentPassword: string,
    newPassword: string
  ): Promise<{ ok: boolean }> => {
    if (newPassword.length < 8 || newPassword.length > 128) {
      throw new ApiError('New master password must be between 8 and 128 characters.', 400);
    }

    const secRef = doc(db, 'users', uid, 'config', 'security');
    let secSnap;
    try {
      secSnap = await getDoc(secRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}/config/security`);
    }

    const hash = secSnap.exists() ? secSnap.data()?.passwordHash : null;
    if (typeof hash !== 'string' || !(await verifySecret(currentPassword, hash))) {
      throw new ApiError('Current password is incorrect.', 401);
    }

    const nextHash = await hashSecret(newPassword);
    try {
      await updateDoc(secRef, {
        passwordHash: nextHash,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/config/security`);
    }
    return { ok: true };
  },

  setVaultKeyphrase: async (
    uid: string,
    keyphrase: string,
    currentPassword?: string
  ): Promise<{ hasVaultKeyphrase: boolean }> => {
    const trimmed = keyphrase.trim();
    if (trimmed.length < 4 || trimmed.length > 128) {
      throw new ApiError('Vault keyphrase must be between 4 and 128 characters.', 400);
    }

    const secRef = doc(db, 'users', uid, 'config', 'security');
    let secSnap;
    try {
      secSnap = await getDoc(secRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}/config/security`);
    }

    if (!secSnap.exists()) {
      throw new ApiError('Master password must be set up first.', 400);
    }

    const secData = secSnap.data();
    const hasExistingPhrase =
      typeof secData?.vaultKeyphraseHash === 'string' && secData.vaultKeyphraseHash.length > 0;

    if (hasExistingPhrase) {
      const pwdHash = typeof secData?.passwordHash === 'string' ? secData.passwordHash : '';
      if (!currentPassword || !(await verifySecret(currentPassword, pwdHash))) {
        throw new ApiError('Enter your current master password to change the Vault keyphrase.', 401);
      }
    }

    const nextHash = await hashSecret(trimmed);
    try {
      await updateDoc(secRef, {
        vaultKeyphraseHash: nextHash,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/config/security`);
    }
    return { hasVaultKeyphrase: true };
  },

  checkVaultKeyphrase: async (uid: string, phrase: string): Promise<{ matched: boolean }> => {
    const trimmed = phrase.trim();
    if (!trimmed) return { matched: false };

    const secRef = doc(db, 'users', uid, 'config', 'security');
    let secSnap;
    try {
      secSnap = await getDoc(secRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}/config/security`);
    }

    const stored = secSnap.exists() ? secSnap.data()?.vaultKeyphraseHash : '';
    if (typeof stored !== 'string' || !stored) {
      return { matched: false };
    }
    const matched = await verifySecret(trimmed, stored);
    return { matched };
  },

  unlockVault: async (
    uid: string,
    phrase: string,
    password: string
  ): Promise<{ apps: LauncherApp[] }> => {
    const trimmed = phrase.trim();
    const secRef = doc(db, 'users', uid, 'config', 'security');
    let secSnap;
    try {
      secSnap = await getDoc(secRef);
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${uid}/config/security`);
    }

    const secData = secSnap.exists() ? secSnap.data() : undefined;
    const phraseHash = typeof secData?.vaultKeyphraseHash === 'string' ? secData.vaultKeyphraseHash : '';
    const pwdHash = typeof secData?.passwordHash === 'string' ? secData.passwordHash : '';

    if (!phraseHash || !trimmed || !(await verifySecret(trimmed, phraseHash))) {
      throw new ApiError('Invalid vault keyphrase.', 403);
    }
    if (!pwdHash || !password || !(await verifySecret(password, pwdHash))) {
      throw new ApiError('Incorrect master password.', 401);
    }

    const hiddenApps = await listCollectionApps(uid, true);
    return { apps: hiddenApps };
  },

  getVaultApps: async (uid: string): Promise<{ apps: LauncherApp[] }> => {
    const apps = await listCollectionApps(uid, true);
    return { apps };
  },

  getDashboard: async (uid: string): Promise<DashboardPayload> => {
    const [apps, categories, bootstrap] = await Promise.all([
      listCollectionApps(uid, false),
      listCollectionCategories(uid),
      api.getBootstrapState(uid),
    ]);

    return {
      apps,
      categories,
      settings: bootstrap.settings,
      hasVaultKeyphrase: bootstrap.hasVaultKeyphrase,
    };
  },

  fetchFavicon: async (url: string): Promise<{ iconDataUrl: string | null }> => {
    const safeUrl = sanitizeHttpUrl(url);
    if (!safeUrl) return { iconDataUrl: null };
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) return { iconDataUrl: null };
      const res = await fetch(`/api/favicon?url=${encodeURIComponent(safeUrl)}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      });
      if (!res.ok) return { iconDataUrl: null };
      const data = (await res.json().catch(() => ({}))) as { iconDataUrl?: string | null };
      return { iconDataUrl: data.iconDataUrl ?? null };
    } catch {
      return { iconDataUrl: null };
    }
  },

  createApp: async (
    uid: string,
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
      nextSortOrder?: number;
    }
  ): Promise<{ app: LauncherApp }> => {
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
    const requirePassword = Boolean(payload.requirePassword);
    const categoryId =
      payload.categoryId && isValidId(payload.categoryId) ? payload.categoryId : null;

    let { iconType, iconValue } = sanitizeIconInput(payload.iconType, payload.iconValue);
    if (iconType === 'favicon' && !iconValue.startsWith('data:image/')) {
      const { iconDataUrl } = await api.fetchFavicon(safeUrl);
      if (iconDataUrl && iconDataUrl.length <= 390_000) {
        iconValue = iconDataUrl;
      }
    }

    const id = crypto.randomUUID();
    const colName = isHidden ? 'vaultApps' : 'apps';
    const sortOrder =
      typeof payload.nextSortOrder === 'number' && Number.isFinite(payload.nextSortOrder)
        ? Math.max(0, Math.min(100_000, Math.round(payload.nextSortOrder)))
        : 0;

    const ref = doc(db, 'users', uid, colName, id);
    try {
      await writeBatch(db)
        .set(ref, {
          id,
          ownerId: uid,
          name,
          url: safeUrl,
          iconType,
          iconValue,
          categoryId,
          description,
          isPinned,
          requirePassword,
          isHidden,
          sortOrder,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
        .commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}/${colName}/${id}`);
    }

    const nowIso = new Date().toISOString();
    return {
      app: {
        id,
        name,
        url: safeUrl,
        iconType,
        iconValue,
        categoryId,
        description,
        isPinned,
        requirePassword,
        isHidden,
        sortOrder,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };
  },

  updateApp: async (
    uid: string,
    existingApp: LauncherApp,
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
    const requirePassword = Boolean(payload.requirePassword);
    const nextHidden =
      typeof payload.isHidden === 'boolean' ? payload.isHidden : existingApp.isHidden;
    const categoryId =
      payload.categoryId && isValidId(payload.categoryId) ? payload.categoryId : null;

    let { iconType, iconValue } = sanitizeIconInput(payload.iconType, payload.iconValue);
    if (
      iconType === 'favicon' &&
      !iconValue.startsWith('data:image/') &&
      payload.refreshFavicon === true
    ) {
      const { iconDataUrl } = await api.fetchFavicon(safeUrl);
      if (iconDataUrl && iconDataUrl.length <= 390_000) {
        iconValue = iconDataUrl;
      }
    }

    const nowIso = new Date().toISOString();

    if (existingApp.isHidden === nextHidden) {
      const colName = nextHidden ? 'vaultApps' : 'apps';
      const ref = doc(db, 'users', uid, colName, existingApp.id);
      try {
        await updateDoc(ref, {
          name,
          url: safeUrl,
          iconType,
          iconValue,
          categoryId,
          description,
          isPinned,
          requirePassword,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/${colName}/${existingApp.id}`);
      }
    } else {
      // Atomic move between apps <-> vaultApps
      const oldCol = existingApp.isHidden ? 'vaultApps' : 'apps';
      const newCol = nextHidden ? 'vaultApps' : 'apps';
      const oldRef = doc(db, 'users', uid, oldCol, existingApp.id);
      const newRef = doc(db, 'users', uid, newCol, existingApp.id);
      const batch = writeBatch(db);
      batch.set(newRef, {
        id: existingApp.id,
        ownerId: uid,
        name,
        url: safeUrl,
        iconType,
        iconValue,
        categoryId,
        description,
        isPinned,
        requirePassword,
        isHidden: nextHidden,
        sortOrder: existingApp.sortOrder,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.delete(oldRef);
      try {
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${uid}/${newCol}/${existingApp.id}`);
      }
    }

    return {
      app: {
        ...existingApp,
        name,
        url: safeUrl,
        iconType,
        iconValue,
        categoryId,
        description,
        isPinned,
        requirePassword,
        isHidden: nextHidden,
        updatedAt: nowIso,
      },
    };
  },

  togglePinApp: async (uid: string, app: LauncherApp): Promise<{ isPinned: boolean }> => {
    const colName = app.isHidden ? 'vaultApps' : 'apps';
    const nextPinned = !app.isPinned;
    try {
      await updateDoc(doc(db, 'users', uid, colName, app.id), {
        isPinned: nextPinned,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/${colName}/${app.id}`);
    }
    return { isPinned: nextPinned };
  },

  reorderApps: async (
    uid: string,
    orderedApps: LauncherApp[],
    scope: 'visible' | 'vault'
  ): Promise<void> => {
    const colName = scope === 'vault' ? 'vaultApps' : 'apps';
    const batch = writeBatch(db);
    orderedApps.forEach((item, index) => {
      batch.update(doc(db, 'users', uid, colName, item.id), {
        sortOrder: index,
        updatedAt: serverTimestamp(),
      });
    });
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/${colName}`);
    }
  },

  deleteApp: async (uid: string, app: LauncherApp): Promise<{ ok: boolean }> => {
    const colName = app.isHidden ? 'vaultApps' : 'apps';
    try {
      await deleteDoc(doc(db, 'users', uid, colName, app.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `users/${uid}/${colName}/${app.id}`);
    }
    return { ok: true };
  },

  createCategory: async (
    uid: string,
    name: string,
    existingCategories: Category[]
  ): Promise<{ category: Category }> => {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 40) {
      throw new ApiError('Category name must be between 1 and 40 characters.', 400);
    }
    if (existingCategories.some((c) => c.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      throw new ApiError('A category with this name already exists.', 409);
    }

    const id = crypto.randomUUID();
    const sortOrder =
      existingCategories.reduce((max, c) => Math.max(max, c.sortOrder), -1) + 1;

    try {
      await writeBatch(db)
        .set(doc(db, 'users', uid, 'categories', id), {
          id,
          ownerId: uid,
          name: trimmed,
          sortOrder,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
        .commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `users/${uid}/categories/${id}`);
    }

    return {
      category: {
        id,
        name: trimmed,
        sortOrder,
        createdAt: new Date().toISOString(),
      },
    };
  },

  updateCategory: async (
    uid: string,
    id: string,
    name: string,
    existingCategories: Category[]
  ): Promise<{ categories: Category[] }> => {
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 40) {
      throw new ApiError('Category name must be between 1 and 40 characters.', 400);
    }
    if (
      existingCategories.some(
        (c) => c.id !== id && c.name.trim().toLowerCase() === trimmed.toLowerCase()
      )
    ) {
      throw new ApiError('Another category with this name already exists.', 409);
    }

    try {
      await updateDoc(doc(db, 'users', uid, 'categories', id), {
        name: trimmed,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/categories/${id}`);
    }

    return {
      categories: existingCategories.map((c) => (c.id === id ? { ...c, name: trimmed } : c)),
    };
  },

  deleteCategory: async (
    uid: string,
    id: string,
    visibleApps: LauncherApp[],
    vaultUnlocked: boolean
  ): Promise<{ categories: Category[]; apps: LauncherApp[]; vaultApps?: LauncherApp[] }> => {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'users', uid, 'categories', id));

    const updatedVisibleApps = visibleApps.map((a) => {
      if (a.categoryId === id) {
        batch.update(doc(db, 'users', uid, 'apps', a.id), {
          categoryId: null,
          updatedAt: serverTimestamp(),
        });
        return { ...a, categoryId: null };
      }
      return a;
    });

    let updatedVaultApps: LauncherApp[] | undefined;
    if (vaultUnlocked) {
      const currentVaultApps = await listCollectionApps(uid, true);
      updatedVaultApps = currentVaultApps.map((a) => {
        if (a.categoryId === id) {
          batch.update(doc(db, 'users', uid, 'vaultApps', a.id), {
            categoryId: null,
            updatedAt: serverTimestamp(),
          });
          return { ...a, categoryId: null };
        }
        return a;
      });
    }

    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `users/${uid}/categories/${id}`);
    }

    const categories = await listCollectionCategories(uid);
    return {
      categories,
      apps: updatedVisibleApps,
      vaultApps: updatedVaultApps,
    };
  },

  updateSettings: async (
    uid: string,
    partial: Partial<LauncherSettings>,
    currentSettings: LauncherSettings
  ): Promise<{ settings: LauncherSettings }> => {
    const updates: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    const next: LauncherSettings = { ...currentSettings };

    if (typeof partial.autoLockMinutes === 'number' && Number.isFinite(partial.autoLockMinutes)) {
      const clamped = Math.max(0, Math.min(1440, Math.round(partial.autoLockMinutes)));
      updates.autoLockMinutes = clamped;
      next.autoLockMinutes = clamped;
    }
    const validThemes: AppearanceTheme[] = ['obsidian', 'midnight', 'graphite', 'daylight'];
    if (partial.appearance && validThemes.includes(partial.appearance)) {
      updates.appearance = partial.appearance;
      next.appearance = partial.appearance;
    }
    const validDensities: GridDensity[] = ['comfortable', 'compact'];
    if (partial.gridDensity && validDensities.includes(partial.gridDensity)) {
      updates.gridDensity = partial.gridDensity;
      next.gridDensity = partial.gridDensity;
    }
    if (typeof partial.brandLogo === 'string') {
      const sanitizedLogo = sanitizeBrandLogo(partial.brandLogo);
      updates.brandLogo = sanitizedLogo;
      next.brandLogo = sanitizedLogo;
    }

    try {
      await updateDoc(doc(db, 'users', uid, 'config', 'settings'), updates);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${uid}/config/settings`);
    }

    return { settings: next };
  },

  getBackup: async (uid: string, includeVault: boolean) => {
    const [categories, visibleApps, bootstrap] = await Promise.all([
      listCollectionCategories(uid),
      listCollectionApps(uid, false),
      api.getBootstrapState(uid),
    ]);
    const hiddenApps = includeVault ? await listCollectionApps(uid, true) : [];

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: bootstrap.settings,
      categories,
      apps: [...visibleApps, ...hiddenApps],
    };
  },

  restoreBackup: async (
    uid: string,
    backupData: unknown,
    hasVaultKey: boolean,
    currentSettings: LauncherSettings
  ): Promise<DashboardPayload> => {
    const payload = backupData as {
      categories?: Array<Record<string, unknown>>;
      apps?: Array<Record<string, unknown>>;
      settings?: Partial<LauncherSettings>;
    };

    if (!payload || !Array.isArray(payload.apps) || !Array.isArray(payload.categories)) {
      throw new ApiError('Invalid backup file format.', 400);
    }

    const [existingCats, existingVisible, existingHidden] = await Promise.all([
      listCollectionCategories(uid),
      listCollectionApps(uid, false),
      listCollectionApps(uid, true),
    ]);

    const categoryIdMap = new Map<string, string>();
    const normalizedCats: Array<{ id: string; name: string; sortOrder: number }> = [];
    const seenCatNames = new Set<string>();

    for (let i = 0; i < Math.min(payload.categories.length, 80); i += 1) {
      const raw = payload.categories[i];
      const name = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 40) : '';
      if (!name || seenCatNames.has(name.toLowerCase())) continue;
      seenCatNames.add(name.toLowerCase());
      const nextId = crypto.randomUUID();
      if (typeof raw.id === 'string' && raw.id.trim()) {
        categoryIdMap.set(raw.id.trim(), nextId);
      }
      normalizedCats.push({
        id: nextId,
        name,
        sortOrder: typeof raw.sortOrder === 'number' ? Math.max(0, Math.round(raw.sortOrder)) : i,
      });
    }

    const normalizedApps: Array<{
      id: string;
      name: string;
      url: string;
      iconType: IconType;
      iconValue: string;
      categoryId: string | null;
      description: string;
      isPinned: boolean;
      requirePassword: boolean;
      isHidden: boolean;
      sortOrder: number;
    }> = [];

    for (let i = 0; i < Math.min(payload.apps.length, 200); i += 1) {
      const raw = payload.apps[i];
      const name = typeof raw?.name === 'string' ? raw.name.trim().slice(0, 80) : '';
      const rawUrl = typeof raw?.url === 'string' ? raw.url.trim() : '';
      const parsedUrl = sanitizeHttpUrl(rawUrl);
      if (!name || !parsedUrl) continue;

      const mappedCatId =
        typeof raw.categoryId === 'string' ? categoryIdMap.get(raw.categoryId) || null : null;
      const { iconType, iconValue } = sanitizeIconInput(raw.iconType, raw.iconValue);
      const isHidden = Boolean(raw.isHidden && hasVaultKey);

      normalizedApps.push({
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
      });
    }

    type BatchOp =
      | { kind: 'delete'; ref: ReturnType<typeof doc> }
      | { kind: 'set'; ref: ReturnType<typeof doc>; data: Record<string, unknown> };

    const ops: BatchOp[] = [];
    for (const c of existingCats) {
      ops.push({ kind: 'delete', ref: doc(db, 'users', uid, 'categories', c.id) });
    }
    for (const a of existingVisible) {
      ops.push({ kind: 'delete', ref: doc(db, 'users', uid, 'apps', a.id) });
    }
    for (const a of existingHidden) {
      ops.push({ kind: 'delete', ref: doc(db, 'users', uid, 'vaultApps', a.id) });
    }

    for (const c of normalizedCats) {
      ops.push({
        kind: 'set',
        ref: doc(db, 'users', uid, 'categories', c.id),
        data: {
          id: c.id,
          ownerId: uid,
          name: c.name,
          sortOrder: c.sortOrder,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }

    for (const a of normalizedApps) {
      const col = a.isHidden ? 'vaultApps' : 'apps';
      ops.push({
        kind: 'set',
        ref: doc(db, 'users', uid, col, a.id),
        data: {
          id: a.id,
          ownerId: uid,
          name: a.name,
          url: a.url,
          iconType: a.iconType,
          iconValue: a.iconValue,
          categoryId: a.categoryId,
          description: a.description,
          isPinned: a.isPinned,
          requirePassword: a.requirePassword,
          isHidden: a.isHidden,
          sortOrder: a.sortOrder,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }

    try {
      const CHUNK_SIZE = 400;
      for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
        const chunk = ops.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const op of chunk) {
          if (op.kind === 'delete') {
            batch.delete(op.ref);
          } else {
            batch.set(op.ref, op.data);
          }
        }
        await batch.commit();
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${uid}/apps`);
    }

    if (payload.settings && typeof payload.settings === 'object') {
      await api.updateSettings(uid, payload.settings, currentSettings);
    }

    return api.getDashboard(uid);
  },
};
