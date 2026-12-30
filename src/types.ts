export type AppearanceTheme = 'obsidian' | 'midnight' | 'graphite' | 'daylight';
export type GridDensity = 'comfortable' | 'compact';
export type IconType = 'favicon' | 'upload' | 'monogram';

export interface Category {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

export interface LauncherApp {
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
  createdAt: string;
  updatedAt: string;
}

export interface LauncherSettings {
  autoLockMinutes: number;
  appearance: AppearanceTheme;
  gridDensity: GridDensity;
  brandLogo: string;
}

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
  envManaged: boolean;
  hasLegacyData?: boolean;
  brandLogo?: string;
  appearance?: AppearanceTheme;
}

export interface DashboardPayload {
  apps: LauncherApp[];
  categories: Category[];
  settings: LauncherSettings;
  hasVaultKeyphrase: boolean;
  hasLegacyData?: boolean;
}
