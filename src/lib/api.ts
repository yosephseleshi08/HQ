import type {
  AuthStatus,
  Category,
  DashboardPayload,
  IconType,
  LauncherApp,
  LauncherSettings,
} from '../types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
  vaultToken?: string | null
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (vaultToken) {
    headers.set('X-Vault-Token', vaultToken);
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      typeof data?.error === 'string' ? data.error : `Request failed (${res.status})`,
      res.status
    );
  }
  return data as T;
}

export const api = {
  getAuthStatus: (token?: string | null) =>
    request<AuthStatus>('/api/auth/status', { method: 'GET' }, token),

  setupMasterPassword: (password: string) =>
    request<{ token: string; settings: LauncherSettings }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  login: (password: string) =>
    request<{ token: string; settings: LauncherSettings }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),

  logout: (token: string) =>
    request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }, token),

  verifyPassword: (token: string, password: string) =>
    request<{ verified: boolean }>(
      '/api/auth/verify',
      { method: 'POST', body: JSON.stringify({ password }) },
      token
    ),

  changePassword: (token: string, currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>(
      '/api/auth/change-password',
      {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      },
      token
    ),

  getDashboard: (token: string) =>
    request<DashboardPayload>('/api/dashboard', { method: 'GET' }, token),

  setVaultKeyphrase: (token: string, keyphrase: string, currentPassword?: string) =>
    request<{ hasVaultKeyphrase: boolean }>(
      '/api/vault/keyphrase',
      {
        method: 'POST',
        body: JSON.stringify({ keyphrase, currentPassword }),
      },
      token
    ),

  checkVaultKeyphrase: (token: string, phrase: string) =>
    request<{ matched: boolean }>(
      '/api/vault/check-keyphrase',
      {
        method: 'POST',
        body: JSON.stringify({ phrase }),
      },
      token
    ),

  unlockVault: (token: string, phrase: string, password: string) =>
    request<{ vaultToken: string; apps: LauncherApp[] }>(
      '/api/vault/unlock',
      {
        method: 'POST',
        body: JSON.stringify({ phrase, password }),
      },
      token
    ),

  lockVault: (token: string, vaultToken: string) =>
    request<{ ok: boolean }>('/api/vault/lock', { method: 'POST' }, token, vaultToken),

  getVaultApps: (token: string, vaultToken: string) =>
    request<{ apps: LauncherApp[] }>('/api/vault/apps', { method: 'GET' }, token, vaultToken),

  fetchFavicon: (token: string, url: string) =>
    request<{ iconDataUrl: string | null }>(
      `/api/favicon?url=${encodeURIComponent(url)}`,
      { method: 'GET' },
      token
    ),

  createApp: (
    token: string,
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
    }
  ) =>
    request<{ app: LauncherApp }>(
      '/api/apps',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  updateApp: (
    token: string,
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
    },
    vaultToken?: string | null
  ) =>
    request<{ app: LauncherApp }>(
      `/api/apps/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify(payload) },
      token,
      vaultToken
    ),

  togglePinApp: (token: string, id: string, vaultToken?: string | null) =>
    request<{ isPinned: boolean }>(
      `/api/apps/${encodeURIComponent(id)}/pin`,
      { method: 'PATCH' },
      token,
      vaultToken
    ),

  reorderApps: (
    token: string,
    orderedIds: string[],
    scope: 'visible' | 'vault' = 'visible',
    vaultToken?: string | null
  ) =>
    request<{ apps: LauncherApp[] }>(
      '/api/apps/reorder',
      { method: 'PATCH', body: JSON.stringify({ orderedIds, scope }) },
      token,
      vaultToken
    ),

  deleteApp: (token: string, id: string, vaultToken?: string | null) =>
    request<{ ok: boolean }>(
      `/api/apps/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      token,
      vaultToken
    ),

  createCategory: (token: string, name: string) =>
    request<{ category: Category }>(
      '/api/categories',
      { method: 'POST', body: JSON.stringify({ name }) },
      token
    ),

  updateCategory: (token: string, id: string, name: string) =>
    request<{ categories: Category[] }>(
      `/api/categories/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify({ name }) },
      token
    ),

  deleteCategory: (token: string, id: string) =>
    request<{ categories: Category[]; apps: LauncherApp[] }>(
      `/api/categories/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      token
    ),

  updateSettings: (token: string, settings: Partial<LauncherSettings>) =>
    request<{ settings: LauncherSettings }>(
      '/api/settings',
      { method: 'PUT', body: JSON.stringify(settings) },
      token
    ),

  getBackup: (token: string, vaultToken?: string | null) =>
    request<{
      version: number;
      exportedAt: string;
      settings: LauncherSettings;
      categories: Category[];
      apps: LauncherApp[];
    }>('/api/backup', { method: 'GET' }, token, vaultToken),

  restoreBackup: (token: string, backupData: unknown) =>
    request<DashboardPayload>(
      '/api/restore',
      { method: 'POST', body: JSON.stringify(backupData) },
      token
    ),
};
