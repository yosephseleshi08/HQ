import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { decryptAtRest, encryptAtRest } from './crypto.ts';

export const DEFAULT_BRAND_LOGO =
  'https://i.ibb.co/8Dp46NRW/asset-17964221518582sebzodpu.jpg';

export type AppearanceTheme = 'obsidian' | 'midnight' | 'graphite' | 'daylight';
export type GridDensity = 'comfortable' | 'compact';
export type IconType = 'favicon' | 'upload' | 'monogram';

export interface CategoryRow {
  id: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

export interface LauncherAppRow {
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

const configuredDbPath = process.env.DATABASE_PATH?.trim() || './data/yosi-hq.db';
const dbFilePath = path.resolve(process.cwd(), configuredDbPath);
fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });

export const db = new Database(dbFilePath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    password_hash TEXT,
    vault_keyphrase_hash TEXT,
    auto_lock_minutes INTEGER NOT NULL DEFAULT 15,
    appearance TEXT NOT NULL DEFAULT 'obsidian',
    grid_density TEXT NOT NULL DEFAULT 'comfortable',
    brand_logo TEXT NOT NULL DEFAULT '',
    seeded INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS apps (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    icon_type TEXT NOT NULL DEFAULT 'favicon',
    icon_value TEXT NOT NULL DEFAULT '#4C8BF5',
    category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
    description TEXT NOT NULL DEFAULT '',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    require_password INTEGER NOT NULL DEFAULT 0,
    is_hidden INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    vault_unlocked INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_apps_hidden_sort ON apps(is_hidden, sort_order);
  CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
`);

function ensureSettingsRow() {
  const existing = db.prepare('SELECT id FROM settings WHERE id = 1').get();
  if (!existing) {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO settings (
        id, password_hash, vault_keyphrase_hash, auto_lock_minutes,
        appearance, grid_density, brand_logo, seeded, created_at, updated_at
      ) VALUES (1, NULL, NULL, 15, 'obsidian', 'comfortable', ?, 0, ?, ?)`
    ).run(DEFAULT_BRAND_LOGO, now, now);
  }
}

ensureSettingsRow();

export function seedStarterDataIfNeeded() {
  const row = db.prepare('SELECT seeded FROM settings WHERE id = 1').get() as
    | { seeded: number }
    | undefined;
  if (row && row.seeded === 1) return;

  const existingAppsCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM apps').get() as { cnt: number }
  ).cnt;

  if (existingAppsCount > 0) {
    db.prepare('UPDATE settings SET seeded = 1, updated_at = ? WHERE id = 1').run(
      new Date().toISOString()
    );
    return;
  }

  const now = new Date().toISOString();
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
      isPinned: 1,
      requirePassword: 1,
      iconValue: '#3B82F6',
    },
    {
      name: 'Ridge Command Center',
      url: 'https://ridge-command-center.ridgewebstudio.com',
      categoryId: catAgencyId,
      description: 'Central operations portal for Ridge Creative',
      isPinned: 1,
      requirePassword: 1,
      iconValue: '#6366F1',
    },
    {
      name: 'Lead Excel',
      url: 'https://lead-excel.pages.dev/',
      categoryId: catAgencyId,
      description: 'Lead sheets and prospect data utility',
      isPinned: 0,
      requirePassword: 1,
      iconValue: '#10B981',
    },
    {
      name: 'YouTube',
      url: 'https://youtube.com',
      categoryId: catMediaId,
      description: 'Video streaming and creator channels',
      isPinned: 0,
      requirePassword: 0,
      iconValue: '#EF4444',
    },
    {
      name: 'Instagram',
      url: 'https://instagram.com',
      categoryId: catMediaId,
      description: 'Visual feed and direct messages',
      isPinned: 0,
      requirePassword: 0,
      iconValue: '#EC4899',
    },
    {
      name: 'Gemini',
      url: 'https://gemini.google.com',
      categoryId: catAiId,
      description: 'Google Gemini workspace',
      isPinned: 1,
      requirePassword: 0,
      iconValue: '#4C8BF5',
    },
    {
      name: 'DeepSeek',
      url: 'https://chat.deepseek.com',
      categoryId: catAiId,
      description: 'DeepSeek reasoning assistant',
      isPinned: 0,
      requirePassword: 0,
      iconValue: '#38BDF8',
    },
    {
      name: 'ChatGPT',
      url: 'https://chatgpt.com',
      categoryId: catAiId,
      description: 'OpenAI ChatGPT workspace',
      isPinned: 0,
      requirePassword: 0,
      iconValue: '#14B8A6',
    },
  ];

  const tx = db.transaction(() => {
    const insertCat = db.prepare(
      'INSERT INTO categories (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)'
    );
    for (const c of starterCategories) {
      insertCat.run(c.id, c.name, c.sortOrder, now);
    }

    const insertApp = db.prepare(
      `INSERT INTO apps (
        id, name, url, icon_type, icon_value, category_id, description,
        is_pinned, require_password, is_hidden, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, 'favicon', ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    );
    starterApps.forEach((a, index) => {
      insertApp.run(
        crypto.randomUUID(),
        a.name,
        encryptAtRest(a.url),
        a.iconValue,
        a.categoryId,
        encryptAtRest(a.description),
        a.isPinned,
        a.requirePassword,
        index,
        now,
        now
      );
    });

    db.prepare('UPDATE settings SET seeded = 1, updated_at = ? WHERE id = 1').run(now);
  });

  tx();
}

interface RawSettingsRow {
  password_hash: string | null;
  vault_keyphrase_hash: string | null;
  auto_lock_minutes: number;
  appearance: string;
  grid_density: string;
  brand_logo: string;
  seeded: number;
}

export function getSettingsRecord(): {
  passwordHash: string | null;
  vaultKeyphraseHash: string | null;
  settings: LauncherSettings;
} {
  ensureSettingsRow();
  const row = db
    .prepare(
      `SELECT password_hash, vault_keyphrase_hash, auto_lock_minutes,
              appearance, grid_density, brand_logo, seeded
       FROM settings WHERE id = 1`
    )
    .get() as RawSettingsRow;

  const validThemes: AppearanceTheme[] = ['obsidian', 'midnight', 'graphite', 'daylight'];
  const validDensities: GridDensity[] = ['comfortable', 'compact'];

  return {
    passwordHash: row.password_hash,
    vaultKeyphraseHash: row.vault_keyphrase_hash,
    settings: {
      autoLockMinutes: Math.max(0, Math.min(1440, Number(row.auto_lock_minutes) || 0)),
      appearance: validThemes.includes(row.appearance as AppearanceTheme)
        ? (row.appearance as AppearanceTheme)
        : 'obsidian',
      gridDensity: validDensities.includes(row.grid_density as GridDensity)
        ? (row.grid_density as GridDensity)
        : 'comfortable',
      brandLogo: typeof row.brand_logo === 'string' ? row.brand_logo : DEFAULT_BRAND_LOGO,
    },
  };
}

export function listCategories(): CategoryRow[] {
  const rows = db
    .prepare('SELECT id, name, sort_order, created_at FROM categories ORDER BY sort_order ASC, name ASC')
    .all() as Array<{ id: string; name: string; sort_order: number; created_at: string }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
  }));
}

interface RawAppDbRow {
  id: string;
  name: string;
  url: string;
  icon_type: string;
  icon_value: string;
  category_id: string | null;
  description: string;
  is_pinned: number;
  require_password: number;
  is_hidden: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export function mapRawApp(r: RawAppDbRow): LauncherAppRow {
  const iconType: IconType =
    r.icon_type === 'upload' || r.icon_type === 'monogram' || r.icon_type === 'favicon'
      ? r.icon_type
      : 'favicon';
  return {
    id: r.id,
    name: r.name,
    url: decryptAtRest(r.url),
    iconType,
    iconValue: r.icon_value,
    categoryId: r.category_id || null,
    description: decryptAtRest(r.description),
    isPinned: r.is_pinned === 1,
    requirePassword: r.require_password === 1,
    isHidden: r.is_hidden === 1,
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function listAppsByVisibility(hidden: boolean): LauncherAppRow[] {
  const rows = db
    .prepare(
      `SELECT id, name, url, icon_type, icon_value, category_id, description,
              is_pinned, require_password, is_hidden, sort_order, created_at, updated_at
       FROM apps WHERE is_hidden = ? ORDER BY sort_order ASC, created_at ASC`
    )
    .all(hidden ? 1 : 0) as RawAppDbRow[];
  return rows.map(mapRawApp);
}

export function getAppById(id: string): LauncherAppRow | null {
  const row = db
    .prepare(
      `SELECT id, name, url, icon_type, icon_value, category_id, description,
              is_pinned, require_password, is_hidden, sort_order, created_at, updated_at
       FROM apps WHERE id = ?`
    )
    .get(id) as RawAppDbRow | undefined;
  return row ? mapRawApp(row) : null;
}

export function getDbFilePath(): string {
  return dbFilePath;
}
