import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { decryptSensitive, encryptSensitive } from './crypto.ts';

export type AppearanceTheme = 'obsidian' | 'midnight' | 'graphite' | 'daylight';
export type GridDensity = 'comfortable' | 'compact';
export type IconType = 'favicon' | 'upload' | 'monogram';

export interface CategoryRecord {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

export interface AppRecord {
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

export const DEFAULT_BRAND_LOGO = 'https://i.ibb.co/8Dp46NRW/asset-17964221518582sebzodpu.jpg';

export interface SettingsRecord {
  autoLockMinutes: number;
  appearance: AppearanceTheme;
  gridDensity: GridDensity;
  brandLogo: string;
}

const resolvedDbPath = process.env.DATABASE_PATH?.trim()
  ? path.resolve(process.env.DATABASE_PATH.trim())
  : path.resolve(process.cwd(), 'data', 'ridge-hq.db');

fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true });

export const db = new Database(resolvedDbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS auth_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    password_hash TEXT NOT NULL,
    vault_keyphrase_hash TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS vault_sessions (
    token_hash TEXT PRIMARY KEY,
    session_token_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    auto_lock_minutes INTEGER NOT NULL DEFAULT 15,
    appearance TEXT NOT NULL DEFAULT 'obsidian',
    grid_density TEXT NOT NULL DEFAULT 'comfortable',
    brand_logo TEXT NOT NULL DEFAULT '',
    seeded INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS apps (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    icon_type TEXT NOT NULL DEFAULT 'favicon',
    icon_value TEXT NOT NULL DEFAULT '',
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    description TEXT NOT NULL DEFAULT '',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    require_password INTEGER NOT NULL DEFAULT 0,
    is_hidden INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

// Safe migration for existing databases
const authCols = db.prepare('PRAGMA table_info(auth_config)').all() as Array<{ name: string }>;
if (!authCols.some((c) => c.name === 'vault_keyphrase_hash')) {
  db.exec(`ALTER TABLE auth_config ADD COLUMN vault_keyphrase_hash TEXT NOT NULL DEFAULT ''`);
}

const appCols = db.prepare('PRAGMA table_info(apps)').all() as Array<{ name: string }>;
if (!appCols.some((c) => c.name === 'require_password')) {
  db.exec('ALTER TABLE apps ADD COLUMN require_password INTEGER NOT NULL DEFAULT 0');
}
if (!appCols.some((c) => c.name === 'is_hidden')) {
  db.exec('ALTER TABLE apps ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0');
}
// Ensure all apps currently in the Agency category have require_password = 1
db.exec(`
  UPDATE apps
  SET require_password = 1
  WHERE category_id IN (SELECT id FROM categories WHERE LOWER(name) = 'agency')
`);

// Safe migration for settings.brand_logo
const settingsCols = db.prepare('PRAGMA table_info(settings)').all() as Array<{ name: string }>;
if (!settingsCols.some((c) => c.name === 'brand_logo')) {
  db.exec(`ALTER TABLE settings ADD COLUMN brand_logo TEXT NOT NULL DEFAULT ''`);
  db.prepare(`UPDATE settings SET brand_logo = ? WHERE id = 1`).run(DEFAULT_BRAND_LOGO);
}

function seedInitialDataIfNeeded() {
  const existingSettings = db.prepare('SELECT id, seeded FROM settings WHERE id = 1').get() as
    | { id: number; seeded: number }
    | undefined;

  if (existingSettings && existingSettings.seeded === 1) {
    return;
  }

  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    if (!existingSettings) {
      db.prepare(
        `INSERT INTO settings (id, auto_lock_minutes, appearance, grid_density, brand_logo, seeded, updated_at)
         VALUES (1, 15, 'obsidian', 'comfortable', ?, 1, ?)`
      ).run(DEFAULT_BRAND_LOGO, now);
    } else {
      db.prepare('UPDATE settings SET seeded = 1, updated_at = ? WHERE id = 1').run(now);
    }

    const appCount = db.prepare('SELECT COUNT(*) as count FROM apps').get() as { count: number };
    if (appCount.count > 0) {
      return;
    }

    const catAgencyId = crypto.randomUUID();
    const catMediaId = crypto.randomUUID();
    const catAiId = crypto.randomUUID();

    const insertCategory = db.prepare(
      'INSERT OR IGNORE INTO categories (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)'
    );
    insertCategory.run(catAgencyId, 'Agency', 0, now);
    insertCategory.run(catMediaId, 'Media', 1, now);
    insertCategory.run(catAiId, 'AI Tools', 2, now);

    const initialApps: Array<{
      name: string;
      url: string;
      categoryId: string;
      description: string;
      isPinned: number;
      monogramColor: string;
    }> = [
      {
        name: 'Outreach Engine Pro',
        url: 'https://crm.ridgewebstudio.com',
        categoryId: catAgencyId,
        description: 'Client outreach and studio CRM workspace',
        isPinned: 1,
        monogramColor: '#3B82F6',
      },
      {
        name: 'Ridge Command Center',
        url: 'https://ridge-command-center.ridgewebstudio.com',
        categoryId: catAgencyId,
        description: 'Central operations portal for Ridge Creative',
        isPinned: 1,
        monogramColor: '#6366F1',
      },
      {
        name: 'Lead Excel',
        url: 'https://lead-excel.pages.dev/',
        categoryId: catAgencyId,
        description: 'Lead sheets and prospect data utility',
        isPinned: 0,
        monogramColor: '#10B981',
      },
      {
        name: 'YouTube',
        url: 'https://youtube.com',
        categoryId: catMediaId,
        description: 'Video streaming and creator channels',
        isPinned: 0,
        monogramColor: '#EF4444',
      },
      {
        name: 'Instagram',
        url: 'https://instagram.com',
        categoryId: catMediaId,
        description: 'Visual feed and direct messages',
        isPinned: 0,
        monogramColor: '#EC4899',
      },
      {
        name: 'Gemini',
        url: 'https://gemini.google.com',
        categoryId: catAiId,
        description: 'Google Gemini workspace',
        isPinned: 1,
        monogramColor: '#4C8BF5',
      },
      {
        name: 'DeepSeek',
        url: 'https://chat.deepseek.com',
        categoryId: catAiId,
        description: 'DeepSeek reasoning assistant',
        isPinned: 0,
        monogramColor: '#38BDF8',
      },
      {
        name: 'ChatGPT',
        url: 'https://chatgpt.com',
        categoryId: catAiId,
        description: 'OpenAI ChatGPT workspace',
        isPinned: 0,
        monogramColor: '#14B8A6',
      },
    ];

    const insertApp = db.prepare(
      `INSERT INTO apps (id, name, url, icon_type, icon_value, category_id, description, is_pinned, require_password, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    initialApps.forEach((app, idx) => {
      insertApp.run(
        crypto.randomUUID(),
        app.name,
        encryptSensitive(app.url),
        'favicon',
        app.monogramColor,
        app.categoryId,
        encryptSensitive(app.description),
        app.isPinned,
        app.categoryId === catAgencyId ? 1 : 0,
        idx,
        now,
        now
      );
    });
  });

  tx();
}

seedInitialDataIfNeeded();

export function getSettings(): SettingsRecord {
  const row = db
    .prepare('SELECT auto_lock_minutes, appearance, grid_density, brand_logo FROM settings WHERE id = 1')
    .get() as
    | {
        auto_lock_minutes: number;
        appearance: AppearanceTheme;
        grid_density: GridDensity;
        brand_logo: string;
      }
    | undefined;

  if (!row) {
    return {
      autoLockMinutes: 15,
      appearance: 'obsidian',
      gridDensity: 'comfortable',
      brandLogo: DEFAULT_BRAND_LOGO,
    };
  }

  return {
    autoLockMinutes: row.auto_lock_minutes,
    appearance: row.appearance,
    gridDensity: row.grid_density,
    brandLogo: row.brand_logo,
  };
}

function isValidBrandLogo(val: string): boolean {
  if (val === '') return true;
  if (val.length > 1_600_000) return false;
  if (/^data:(image\/(?:png|jpeg|webp|gif));base64,[A-Za-z0-9+/=]+$/.test(val)) {
    return true;
  }
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function updateSettings(next: Partial<SettingsRecord>): SettingsRecord {
  const current = getSettings();
  const autoLockMinutes =
    typeof next.autoLockMinutes === 'number' &&
    Number.isFinite(next.autoLockMinutes) &&
    next.autoLockMinutes >= 0 &&
    next.autoLockMinutes <= 1440
      ? Math.round(next.autoLockMinutes)
      : current.autoLockMinutes;

  const validThemes: AppearanceTheme[] = ['obsidian', 'midnight', 'graphite', 'daylight'];
  const appearance =
    next.appearance && validThemes.includes(next.appearance) ? next.appearance : current.appearance;

  const validDensities: GridDensity[] = ['comfortable', 'compact'];
  const gridDensity =
    next.gridDensity && validDensities.includes(next.gridDensity)
      ? next.gridDensity
      : current.gridDensity;

  const brandLogo =
    typeof next.brandLogo === 'string' && isValidBrandLogo(next.brandLogo.trim())
      ? next.brandLogo.trim()
      : current.brandLogo;

  db.prepare(
    `UPDATE settings
     SET auto_lock_minutes = ?, appearance = ?, grid_density = ?, brand_logo = ?, updated_at = ?
     WHERE id = 1`
  ).run(autoLockMinutes, appearance, gridDensity, brandLogo, new Date().toISOString());

  return { autoLockMinutes, appearance, gridDensity, brandLogo };
}

export function listCategories(): CategoryRecord[] {
  const rows = db
    .prepare('SELECT id, name, sort_order, created_at FROM categories ORDER BY sort_order ASC, name ASC')
    .all() as Array<{ id: string; name: string; sort_order: number; created_at: string }>;

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
  }));
}

export function getVaultKeyphraseHash(): string {
  const row = db
    .prepare('SELECT vault_keyphrase_hash FROM auth_config WHERE id = 1')
    .get() as { vault_keyphrase_hash: string } | undefined;
  return row?.vault_keyphrase_hash || '';
}

export function hasVaultKeyphrase(): boolean {
  return getVaultKeyphraseHash().length > 0;
}

export function listApps(visibility: 'visible' | 'hidden' | 'all' = 'visible'): AppRecord[] {
  const whereClause =
    visibility === 'visible'
      ? 'WHERE is_hidden = 0'
      : visibility === 'hidden'
        ? 'WHERE is_hidden = 1'
        : '';

  const rows = db
    .prepare(
      `SELECT id, name, url, icon_type, icon_value, category_id, description, is_pinned, require_password, is_hidden, sort_order, created_at, updated_at
       FROM apps
       ${whereClause}
       ORDER BY sort_order ASC, created_at ASC`
    )
    .all() as Array<{
    id: string;
    name: string;
    url: string;
    icon_type: IconType;
    icon_value: string;
    category_id: string | null;
    description: string;
    is_pinned: number;
    require_password: number;
    is_hidden: number;
    sort_order: number;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    url: decryptSensitive(row.url),
    iconType: row.icon_type,
    iconValue: decryptSensitive(row.icon_value),
    categoryId: row.category_id,
    description: decryptSensitive(row.description),
    isPinned: row.is_pinned === 1,
    requirePassword: row.require_password === 1,
    isHidden: row.is_hidden === 1,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}
