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
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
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
      refreshFavicon?: boolean;
    }
  ) =>
    request<{ app: LauncherApp }>(
      `/api/apps/${encodeURIComponent(id)}`,
      { method: 'PUT', body: JSON.stringify(payload) },
      token
    ),

  togglePinApp: (token: string, id: string) =>
    request<{ isPinned: boolean }>(
      `/api/apps/${encodeURIComponent(id)}/pin`,
      { method: 'PATCH' },
      token
    ),

  reorderApps: (token: string, orderedIds: string[]) =>
    request<{ apps: LauncherApp[] }>(
      '/api/apps/reorder',
      { method: 'PATCH', body: JSON.stringify({ orderedIds }) },
      token
    ),

  deleteApp: (token: string, id: string) =>
    request<{ ok: boolean }>(
      `/api/apps/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      token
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

  getBackup: (token: string) =>
    request<{
      version: number;
      exportedAt: string;
      settings: LauncherSettings;
      categories: Category[];
      apps: LauncherApp[];
    }>('/api/backup', { method: 'GET' }, token),

  restoreBackup: (token: string, backupData: unknown) =>
    request<DashboardPayload>(
      '/api/restore',
      { method: 'POST', body: JSON.stringify(backupData) },
      token
    ),
};
