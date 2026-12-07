import type {
  AuthStatus,
  Category,
  DashboardPayload,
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

// Held strictly in JS memory so closing/refreshing always returns to the Master Password lock screen
let sessionToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

export function clearSessionToken() {
  sessionToken = null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (sessionToken) {
    headers.set('Authorization', `Bearer ${sessionToken}`);
  }

  const res = await fetch(path, {
    ...init,
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;

  if (!res.ok) {
    if (res.status === 401 && sessionToken) {
      sessionToken = null;
      unauthorizedHandler?.();
    }
    const msg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status);
  }

  return data as T;
}

export const api = {
  getAuthStatus: () => request<AuthStatus>('/api/auth/status'),

  setupMasterPassword: async (
    password: string
  ): Promise<{ settings: LauncherSettings }> => {
    const res = await request<{ token: string; settings: LauncherSettings }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    sessionToken = res.token;
    return { settings: res.settings };
  },

  login: async (password: string): Promise<{ settings: LauncherSettings }> => {
    const res = await request<{ token: string; settings: LauncherSettings }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    });
    sessionToken = res.token;
    return { settings: res.settings };
  },

  lock: async (): Promise<void> => {
    const token = sessionToken;
    sessionToken = null;
    if (!token) return;
    await fetch('/api/auth/lock', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  },

  verifyPassword: (password: string) =>
    request<{ verified: boolean }>('/api/auth/verify', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  setVaultKeyphrase: (keyphrase: string, currentPassword?: string) =>
    request<{ hasVaultKeyphrase: boolean }>('/api/vault/keyphrase', {
      method: 'POST',
      body: JSON.stringify({ keyphrase, currentPassword }),
    }),

  checkVaultKeyphrase: (phrase: string) =>
    request<{ matched: boolean }>('/api/vault/check', {
      method: 'POST',
      body: JSON.stringify({ phrase }),
    }),

  unlockVault: (phrase: string, password: string) =>
    request<{ apps: LauncherApp[] }>('/api/vault/unlock', {
      method: 'POST',
      body: JSON.stringify({ phrase, password }),
    }),

  lockVault: () =>
    request<{ ok: boolean }>('/api/vault/lock', {
      method: 'POST',
    }),

  getVaultApps: () => request<{ apps: LauncherApp[] }>('/api/vault/apps'),

  getDashboard: () => request<DashboardPayload>('/api/dashboard'),

  fetchFavicon: async (url: string): Promise<{ iconDataUrl: string | null }> => {
    try {
      return await request<{ iconDataUrl: string | null }>(
        `/api/favicon?url=${encodeURIComponent(url)}`
      );
    } catch {
      return { iconDataUrl: null };
    }
  },

  createApp: (payload: {
    name: string;
    url: string;
    iconType: IconType;
    iconValue: string;
    categoryId: string | null;
    description: string;
    isPinned: boolean;
    requirePassword?: boolean;
    isHidden?: boolean;
  }) =>
    request<{ app: LauncherApp }>('/api/apps', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateApp: (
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
  ) =>
    request<{ app: LauncherApp }>(`/api/apps/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  togglePinApp: (id: string) =>
    request<{ isPinned: boolean }>(`/api/apps/${encodeURIComponent(id)}/pin`, {
      method: 'PATCH',
    }),

  reorderApps: (orderedIds: string[], scope: 'visible' | 'vault') =>
    request<{ ok: boolean }>('/api/apps/reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds, scope }),
    }),

  deleteApp: (id: string) =>
    request<{ ok: boolean }>(`/api/apps/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  createCategory: (name: string) =>
    request<{ category: Category }>('/api/categories', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  updateCategory: (id: string, name: string) =>
    request<{ categories: Category[] }>(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ name }),
    }),

  deleteCategory: (id: string) =>
    request<{
      categories: Category[];
      apps: LauncherApp[];
      vaultApps?: LauncherApp[];
    }>(`/api/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  updateSettings: (partial: Partial<LauncherSettings>) =>
    request<{ settings: LauncherSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(partial),
    }),

  getBackup: () => request<Record<string, unknown>>('/api/backup'),

  restoreBackup: (backupData: unknown) =>
    request<DashboardPayload>('/api/restore', {
      method: 'POST',
      body: JSON.stringify(backupData),
    }),
};
