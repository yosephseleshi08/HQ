import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  encryptAtRest,
  generateSessionToken,
  hashSecret,
  hashSessionToken,
  timingSafeStringEqual,
  verifySecret,
} from './server/crypto.ts';
import {
  db,
  DEFAULT_BRAND_LOGO,
  getAppById,
  getSettingsRecord,
  listAppsByVisibility,
  listCategories,
  seedStarterDataIfNeeded,
  type AppearanceTheme,
  type GridDensity,
  type IconType,
} from './server/db.ts';
import {
  fetchSiteFaviconDataUrl,
  isValidUploadedIconDataUrl,
  validateExternalHttpUrl,
} from './server/favicon.ts';

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production' || process.argv.includes('--prod');

app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

// Security headers (no X-Frame-Options so AI Studio preview iframe works seamlessly)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
});

// Simple in-memory rate limiter for password / vault verification attempts
const authAttempts = new Map<string, { count: number; resetAt: number }>();
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const MAX_AUTH_FAILURES = 12;

function getClientKey(req: Request): string {
  return req.ip || 'local';
}

function checkRateLimit(req: Request, res: Response): boolean {
  const key = getClientKey(req);
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (entry) {
    if (now > entry.resetAt) {
      authAttempts.delete(key);
    } else if (entry.count >= MAX_AUTH_FAILURES) {
      res.status(429).json({
        error: 'Too many failed password attempts. Please wait a few minutes and try again.',
      });
      return false;
    }
  }
  return true;
}

function recordAuthFailure(req: Request) {
  const key = getClientKey(req);
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(key, { count: 1, resetAt: now + AUTH_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearAuthFailures(req: Request) {
  authAttempts.delete(getClientKey(req));
}

function getEnvMasterPassword(): string | null {
  const val = process.env.MASTER_PASSWORD;
  if (typeof val === 'string' && val.trim().length > 0) {
    return val;
  }
  return null;
}

async function verifyMasterPassword(candidate: string): Promise<boolean> {
  const envPwd = getEnvMasterPassword();
  if (envPwd !== null) {
    return timingSafeStringEqual(candidate, envPwd);
  }
  const { passwordHash } = getSettingsRecord();
  if (!passwordHash) return false;
  return verifySecret(candidate, passwordHash);
}

interface SessionContext {
  id: string;
  vaultUnlocked: boolean;
}

interface AuthedRequest extends Request {
  authSession?: SessionContext;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

function createSession(): string {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresIso = new Date(now + SESSION_TTL_MS).toISOString();
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const id = crypto.randomUUID();

  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
  db.prepare(
    `INSERT INTO sessions (id, token_hash, vault_unlocked, created_at, last_seen_at, expires_at)
     VALUES (?, ?, 0, ?, ?, ?)`
  ).run(id, tokenHash, nowIso, nowIso, expiresIso);

  return token;
}

function lookupSession(token: string): SessionContext | null {
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const row = db
    .prepare(
      'SELECT id, vault_unlocked, expires_at FROM sessions WHERE token_hash = ?'
    )
    .get(tokenHash) as
    | { id: string; vault_unlocked: number; expires_at: string }
    | undefined;

  if (!row) return null;
  if (row.expires_at <= nowIso) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    return null;
  }

  const nextExpiresIso = new Date(now + SESSION_TTL_MS).toISOString();
  db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(
    nowIso,
    nextExpiresIso,
    row.id
  );

  return {
    id: row.id,
    vaultUnlocked: row.vault_unlocked === 1,
  };
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const session = lookupSession(token);
  if (!session) {
    res.status(401).json({ error: 'Session expired or invalid. Please unlock again.' });
    return;
  }
  req.authSession = session;
  next();
}

function sanitizeHttpUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  const parsed = validateExternalHttpUrl(rawUrl);
  if (!parsed) return null;
  const str = parsed.toString();
  if (str.length < 8 || str.length > 2048) return null;
  return str;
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
    throw new Error('Icon image is too large.');
  }

  if (type === 'upload') {
    if (isValidUploadedIconDataUrl(rawVal) || sanitizeHttpUrl(rawVal)) {
      return { iconType: 'upload', iconValue: rawVal };
    }
    return { iconType: 'monogram', iconValue: '#4C8BF5' };
  }

  if (type === 'favicon') {
    const isFaviconData = /^data:(image\/(?:png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon));base64,[A-Za-z0-9+/=]+$/.test(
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

function sanitizeBrandLogo(val: unknown): string | null {
  if (typeof val !== 'string') return DEFAULT_BRAND_LOGO;
  const trimmed = val.trim();
  if (trimmed === '') return '';
  if (trimmed.length > 1_600_000) return null;
  if (isValidUploadedIconDataUrl(trimmed)) {
    return trimmed;
  }
  return sanitizeHttpUrl(trimmed);
}

function normalizeCategoryId(rawCatId: unknown): string | null {
  if (typeof rawCatId !== 'string' || !rawCatId.trim()) return null;
  const found = db.prepare('SELECT id FROM categories WHERE id = ?').get(rawCatId.trim());
  return found ? rawCatId.trim() : null;
}

// --- Health & Auth Routes ---

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/auth/status', (req, res) => {
  const envManaged = getEnvMasterPassword() !== null;
  const { passwordHash, settings } = getSettingsRecord();
  const initialized = envManaged || Boolean(passwordHash);
  const token = extractBearerToken(req);
  const authenticated = Boolean(token && lookupSession(token));

  res.json({
    initialized,
    authenticated,
    envManaged,
    brandLogo: settings.brandLogo,
  });
});

app.post('/api/auth/setup', async (req, res) => {
  if (getEnvMasterPassword() !== null) {
    res.status(409).json({
      error: 'Master password is managed by server environment configuration.',
    });
    return;
  }

  const { passwordHash } = getSettingsRecord();
  if (passwordHash) {
    res.status(409).json({ error: 'Master password is already configured.' });
    return;
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'Master password must be between 8 and 128 characters.' });
    return;
  }

  const hash = await hashSecret(password);
  const now = new Date().toISOString();

  // Claim atomically only if still unclaimed
  const result = db
    .prepare(
      'UPDATE settings SET password_hash = ?, updated_at = ? WHERE id = 1 AND password_hash IS NULL'
    )
    .run(hash, now);

  if (result.changes === 0) {
    res.status(409).json({ error: 'Master password is already configured.' });
    return;
  }

  seedStarterDataIfNeeded();
  const token = createSession();
  const { settings } = getSettingsRecord();
  res.status(201).json({ token, settings });
});

app.post('/api/auth/login', async (req, res) => {
  if (!checkRateLimit(req, res)) return;

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!password) {
    res.status(400).json({ error: 'Please enter your master password.' });
    return;
  }

  const ok = await verifyMasterPassword(password);
  if (!ok) {
    recordAuthFailure(req);
    res.status(401).json({ error: 'Incorrect master password.' });
    return;
  }

  clearAuthFailures(req);
  seedStarterDataIfNeeded();
  const token = createSession();
  const { settings } = getSettingsRecord();
  res.json({ token, settings });
});

app.post('/api/auth/lock', requireAuth, (req: AuthedRequest, res) => {
  if (req.authSession) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(req.authSession.id);
  }
  res.json({ ok: true });
});

app.post('/api/auth/verify', requireAuth, async (req: AuthedRequest, res) => {
  if (!checkRateLimit(req, res)) return;

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!password) {
    res.status(400).json({ error: 'Please enter your master password.' });
    return;
  }

  const ok = await verifyMasterPassword(password);
  if (!ok) {
    recordAuthFailure(req);
    res.status(401).json({ error: 'Incorrect master password.' });
    return;
  }

  clearAuthFailures(req);
  res.json({ verified: true });
});

app.post('/api/auth/change-password', requireAuth, async (req: AuthedRequest, res) => {
  if (getEnvMasterPassword() !== null) {
    res.status(400).json({
      error: 'Password is managed by the MASTER_PASSWORD environment variable.',
    });
    return;
  }

  const currentPassword =
    typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (newPassword.length < 8 || newPassword.length > 128) {
    res.status(400).json({ error: 'New master password must be between 8 and 128 characters.' });
    return;
  }

  const ok = await verifyMasterPassword(currentPassword);
  if (!ok) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  const nextHash = await hashSecret(newPassword);
  const now = new Date().toISOString();
  db.prepare('UPDATE settings SET password_hash = ?, updated_at = ? WHERE id = 1').run(
    nextHash,
    now
  );

  // Revoke any other active sessions
  if (req.authSession) {
    db.prepare('DELETE FROM sessions WHERE id != ?').run(req.authSession.id);
  }

  res.json({ ok: true });
});

// --- Hidden Vault Routes ---

app.post('/api/vault/keyphrase', requireAuth, async (req: AuthedRequest, res) => {
  const keyphrase = typeof req.body?.keyphrase === 'string' ? req.body.keyphrase.trim() : '';
  const currentPassword =
    typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';

  if (keyphrase.length < 4 || keyphrase.length > 128) {
    res.status(400).json({ error: 'Vault keyphrase must be between 4 and 128 characters.' });
    return;
  }

  const { vaultKeyphraseHash } = getSettingsRecord();
  if (vaultKeyphraseHash) {
    const ok = await verifyMasterPassword(currentPassword);
    if (!ok) {
      res
        .status(401)
        .json({ error: 'Enter your current master password to change the Vault keyphrase.' });
      return;
    }
  }

  const nextHash = await hashSecret(keyphrase);
  db.prepare('UPDATE settings SET vault_keyphrase_hash = ?, updated_at = ? WHERE id = 1').run(
    nextHash,
    new Date().toISOString()
  );

  res.json({ hasVaultKeyphrase: true });
});

app.post('/api/vault/check', requireAuth, async (req: AuthedRequest, res) => {
  const phrase = typeof req.body?.phrase === 'string' ? req.body.phrase.trim() : '';
  if (!phrase) {
    res.json({ matched: false });
    return;
  }

  const { vaultKeyphraseHash } = getSettingsRecord();
  if (!vaultKeyphraseHash) {
    res.json({ matched: false });
    return;
  }

  const matched = await verifySecret(phrase, vaultKeyphraseHash);
  res.json({ matched });
});

app.post('/api/vault/unlock', requireAuth, async (req: AuthedRequest, res) => {
  if (!checkRateLimit(req, res)) return;

  const phrase = typeof req.body?.phrase === 'string' ? req.body.phrase.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const { vaultKeyphraseHash } = getSettingsRecord();

  if (!vaultKeyphraseHash || !phrase || !(await verifySecret(phrase, vaultKeyphraseHash))) {
    recordAuthFailure(req);
    res.status(403).json({ error: 'Invalid vault keyphrase.' });
    return;
  }

  if (!password || !(await verifyMasterPassword(password))) {
    recordAuthFailure(req);
    res.status(401).json({ error: 'Incorrect master password.' });
    return;
  }

  clearAuthFailures(req);
  if (req.authSession) {
    db.prepare('UPDATE sessions SET vault_unlocked = 1 WHERE id = ?').run(req.authSession.id);
  }

  res.json({ apps: listAppsByVisibility(true) });
});

app.post('/api/vault/lock', requireAuth, (req: AuthedRequest, res) => {
  if (req.authSession) {
    db.prepare('UPDATE sessions SET vault_unlocked = 0 WHERE id = ?').run(req.authSession.id);
  }
  res.json({ ok: true });
});

app.get('/api/vault/apps', requireAuth, (req: AuthedRequest, res) => {
  if (!req.authSession?.vaultUnlocked) {
    res.status(403).json({ error: 'Hidden Vault is locked.' });
    return;
  }
  res.json({ apps: listAppsByVisibility(true) });
});

// --- Dashboard & Favicon ---

app.get('/api/dashboard', requireAuth, (_req, res) => {
  const { vaultKeyphraseHash, settings } = getSettingsRecord();
  const apps = listAppsByVisibility(false);
  const categories = listCategories();

  res.json({
    apps,
    categories,
    settings,
    hasVaultKeyphrase: Boolean(vaultKeyphraseHash),
  });
});

app.get('/api/favicon', requireAuth, async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  if (!validateExternalHttpUrl(rawUrl)) {
    res.status(400).json({ error: 'Invalid http/https URL.' });
    return;
  }
  const iconDataUrl = await fetchSiteFaviconDataUrl(rawUrl);
  res.json({ iconDataUrl });
});

// --- Applications CRUD ---

app.post('/api/apps', requireAuth, async (req: AuthedRequest, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 80) {
    res.status(400).json({ error: 'Application name must be between 1 and 80 characters.' });
    return;
  }

  const safeUrl = sanitizeHttpUrl(req.body?.url);
  if (!safeUrl) {
    res.status(400).json({ error: 'Please enter a valid http:// or https:// website URL.' });
    return;
  }

  const description =
    typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : '';
  const isPinned = Boolean(req.body?.isPinned);
  const isHidden = Boolean(req.body?.isHidden);
  const requirePassword = isHidden ? false : Boolean(req.body?.requirePassword);
  const categoryId = normalizeCategoryId(req.body?.categoryId);

  if (isHidden) {
    const { vaultKeyphraseHash } = getSettingsRecord();
    if (!vaultKeyphraseHash) {
      res.status(400).json({ error: 'Configure a Hidden Vault keyphrase first.' });
      return;
    }
  }

  let iconType: IconType;
  let iconValue: string;
  try {
    ({ iconType, iconValue } = sanitizeIconInput(req.body?.iconType, req.body?.iconValue));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid icon.' });
    return;
  }

  if (iconType === 'favicon' && !iconValue.startsWith('data:image/')) {
    const fetched = await fetchSiteFaviconDataUrl(safeUrl);
    if (fetched) {
      iconValue = fetched;
    }
  }

  const maxOrderRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM apps WHERE is_hidden = ?')
    .get(isHidden ? 1 : 0) as { max_order: number };
  const sortOrder = maxOrderRow.max_order + 1;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO apps (
      id, name, url, icon_type, icon_value, category_id, description,
      is_pinned, require_password, is_hidden, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    name,
    encryptAtRest(safeUrl),
    iconType,
    iconValue,
    categoryId,
    encryptAtRest(description),
    isPinned ? 1 : 0,
    requirePassword ? 1 : 0,
    isHidden ? 1 : 0,
    sortOrder,
    now,
    now
  );

  const created = getAppById(id);
  res.status(201).json({ app: created });
});

app.put('/api/apps/reorder', requireAuth, (req: AuthedRequest, res) => {
  const orderedIds: unknown = req.body?.orderedIds;
  const scope = req.body?.scope === 'vault' ? 'vault' : 'visible';

  if (scope === 'vault' && !req.authSession?.vaultUnlocked) {
    res.status(403).json({ error: 'Hidden Vault is locked.' });
    return;
  }

  if (!Array.isArray(orderedIds) || !orderedIds.every((id) => typeof id === 'string')) {
    res.status(400).json({ error: 'Invalid reorder payload.' });
    return;
  }

  const hiddenFlag = scope === 'vault' ? 1 : 0;
  const now = new Date().toISOString();
  const updateStmt = db.prepare(
    'UPDATE apps SET sort_order = ?, updated_at = ? WHERE id = ? AND is_hidden = ?'
  );

  const tx = db.transaction(() => {
    orderedIds.forEach((id, index) => {
      updateStmt.run(index, now, id, hiddenFlag);
    });
  });

  tx();
  res.json({ ok: true });
});

app.put('/api/apps/:id', requireAuth, async (req: AuthedRequest, res) => {
  const existing = getAppById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }
  if (existing.isHidden && !req.authSession?.vaultUnlocked) {
    res.status(403).json({ error: 'Hidden Vault is locked.' });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 80) {
    res.status(400).json({ error: 'Application name must be between 1 and 80 characters.' });
    return;
  }

  const safeUrl = sanitizeHttpUrl(req.body?.url);
  if (!safeUrl) {
    res.status(400).json({ error: 'Please enter a valid http:// or https:// website URL.' });
    return;
  }

  const description =
    typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : '';
  const isPinned = Boolean(req.body?.isPinned);
  const nextHidden =
    typeof req.body?.isHidden === 'boolean' ? req.body.isHidden : existing.isHidden;
  const requirePassword = nextHidden ? false : Boolean(req.body?.requirePassword);
  const categoryId = normalizeCategoryId(req.body?.categoryId);

  if (nextHidden && !existing.isHidden) {
    const { vaultKeyphraseHash } = getSettingsRecord();
    if (!vaultKeyphraseHash) {
      res.status(400).json({ error: 'Configure a Hidden Vault keyphrase first.' });
      return;
    }
  }

  let iconType: IconType;
  let iconValue: string;
  try {
    ({ iconType, iconValue } = sanitizeIconInput(req.body?.iconType, req.body?.iconValue));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid icon.' });
    return;
  }

  if (
    iconType === 'favicon' &&
    !iconValue.startsWith('data:image/') &&
    req.body?.refreshFavicon === true
  ) {
    const fetched = await fetchSiteFaviconDataUrl(safeUrl);
    if (fetched) {
      iconValue = fetched;
    }
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE apps
     SET name = ?, url = ?, icon_type = ?, icon_value = ?, category_id = ?,
         description = ?, is_pinned = ?, require_password = ?, is_hidden = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    name,
    encryptAtRest(safeUrl),
    iconType,
    iconValue,
    categoryId,
    encryptAtRest(description),
    isPinned ? 1 : 0,
    requirePassword ? 1 : 0,
    nextHidden ? 1 : 0,
    now,
    existing.id
  );

  res.json({ app: getAppById(existing.id) });
});

app.patch('/api/apps/:id/pin', requireAuth, (req: AuthedRequest, res) => {
  const existing = getAppById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }
  if (existing.isHidden && !req.authSession?.vaultUnlocked) {
    res.status(403).json({ error: 'Hidden Vault is locked.' });
    return;
  }

  const nextPinned = !existing.isPinned;
  db.prepare('UPDATE apps SET is_pinned = ?, updated_at = ? WHERE id = ?').run(
    nextPinned ? 1 : 0,
    new Date().toISOString(),
    existing.id
  );

  res.json({ isPinned: nextPinned });
});

app.delete('/api/apps/:id', requireAuth, (req: AuthedRequest, res) => {
  const existing = getAppById(req.params.id);
  if (!existing) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }
  if (existing.isHidden && !req.authSession?.vaultUnlocked) {
    res.status(403).json({ error: 'Hidden Vault is locked.' });
    return;
  }

  db.prepare('DELETE FROM apps WHERE id = ?').run(existing.id);
  res.json({ ok: true });
});

// --- Categories CRUD ---

app.post('/api/categories', requireAuth, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 40) {
    res.status(400).json({ error: 'Category name must be between 1 and 40 characters.' });
    return;
  }

  const existing = listCategories();
  if (existing.some((c) => c.name.trim().toLowerCase() === name.toLowerCase())) {
    res.status(409).json({ error: 'A category with this name already exists.' });
    return;
  }

  const sortOrder = existing.reduce((max, c) => Math.max(max, c.sortOrder), -1) + 1;
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  db.prepare('INSERT INTO categories (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)').run(
    id,
    name,
    sortOrder,
    createdAt
  );

  res.status(201).json({
    category: { id, name, sortOrder, createdAt },
  });
});

app.put('/api/categories/:id', requireAuth, (req, res) => {
  const id = req.params.id;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 40) {
    res.status(400).json({ error: 'Category name must be between 1 and 40 characters.' });
    return;
  }

  const existing = listCategories();
  if (!existing.some((c) => c.id === id)) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }
  if (existing.some((c) => c.id !== id && c.name.trim().toLowerCase() === name.toLowerCase())) {
    res.status(409).json({ error: 'Another category with this name already exists.' });
    return;
  }

  db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(name, id);
  res.json({ categories: listCategories() });
});

app.delete('/api/categories/:id', requireAuth, (req: AuthedRequest, res) => {
  const id = req.params.id;
  const now = new Date().toISOString();

  const tx = db.transaction(() => {
    db.prepare('UPDATE apps SET category_id = NULL, updated_at = ? WHERE category_id = ?').run(
      now,
      id
    );
    db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  });
  tx();

  res.json({
    categories: listCategories(),
    apps: listAppsByVisibility(false),
    vaultApps: req.authSession?.vaultUnlocked ? listAppsByVisibility(true) : undefined,
  });
});

// --- Settings & Backup ---

app.put('/api/settings', requireAuth, (req, res) => {
  const current = getSettingsRecord().settings;
  const next = { ...current };

  if (typeof req.body?.autoLockMinutes === 'number' && Number.isFinite(req.body.autoLockMinutes)) {
    next.autoLockMinutes = Math.max(0, Math.min(1440, Math.round(req.body.autoLockMinutes)));
  }

  const validThemes: AppearanceTheme[] = ['obsidian', 'midnight', 'graphite', 'daylight'];
  if (validThemes.includes(req.body?.appearance)) {
    next.appearance = req.body.appearance;
  }

  const validDensities: GridDensity[] = ['comfortable', 'compact'];
  if (validDensities.includes(req.body?.gridDensity)) {
    next.gridDensity = req.body.gridDensity;
  }

  if (typeof req.body?.brandLogo === 'string') {
    const sanitized = sanitizeBrandLogo(req.body.brandLogo);
    if (sanitized === null) {
      res.status(400).json({ error: 'Brand logo must be a valid image URL or uploaded image.' });
      return;
    }
    next.brandLogo = sanitized;
  }

  db.prepare(
    `UPDATE settings
     SET auto_lock_minutes = ?, appearance = ?, grid_density = ?, brand_logo = ?, updated_at = ?
     WHERE id = 1`
  ).run(
    next.autoLockMinutes,
    next.appearance,
    next.gridDensity,
    next.brandLogo,
    new Date().toISOString()
  );

  res.json({ settings: next });
});

app.get('/api/backup', requireAuth, (req: AuthedRequest, res) => {
  const { settings } = getSettingsRecord();
  const categories = listCategories();
  const visibleApps = listAppsByVisibility(false);
  const hiddenApps = req.authSession?.vaultUnlocked ? listAppsByVisibility(true) : [];

  res.json({
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    categories,
    apps: [...visibleApps, ...hiddenApps],
  });
});

app.post('/api/restore', requireAuth, (req, res) => {
  const payload = req.body as {
    categories?: Array<Record<string, unknown>>;
    apps?: Array<Record<string, unknown>>;
    settings?: Record<string, unknown>;
  };

  if (!payload || !Array.isArray(payload.apps) || !Array.isArray(payload.categories)) {
    res.status(400).json({ error: 'Invalid backup file format.' });
    return;
  }

  const { vaultKeyphraseHash, settings: currentSettings } = getSettingsRecord();
  const hasVaultKey = Boolean(vaultKeyphraseHash);
  const now = new Date().toISOString();

  const catIdMap = new Map<string, string>();
  const seenCatNames = new Set<string>();
  const normalizedCats: Array<{ id: string; name: string; sortOrder: number }> = [];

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
      // keep safe fallback
    }

    const mappedCatId =
      typeof raw.categoryId === 'string' ? catIdMap.get(raw.categoryId) || null : null;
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

  const nextSettings = { ...currentSettings };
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
      const sanitizedLogo = sanitizeBrandLogo(payload.settings.brandLogo);
      if (sanitizedLogo !== null) {
        nextSettings.brandLogo = sanitizedLogo;
      }
    }
  }

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM apps').run();
    db.prepare('DELETE FROM categories').run();

    const insertCat = db.prepare(
      'INSERT INTO categories (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)'
    );
    for (const c of normalizedCats) {
      insertCat.run(c.id, c.name, c.sortOrder, now);
    }

    const insertApp = db.prepare(
      `INSERT INTO apps (
        id, name, url, icon_type, icon_value, category_id, description,
        is_pinned, require_password, is_hidden, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const a of normalizedApps) {
      insertApp.run(
        a.id,
        a.name,
        encryptAtRest(a.url),
        a.iconType,
        a.iconValue,
        a.categoryId,
        encryptAtRest(a.description),
        a.isPinned ? 1 : 0,
        a.requirePassword ? 1 : 0,
        a.isHidden ? 1 : 0,
        a.sortOrder,
        now,
        now
      );
    }

    db.prepare(
      `UPDATE settings
       SET auto_lock_minutes = ?, appearance = ?, grid_density = ?, brand_logo = ?, seeded = 1, updated_at = ?
       WHERE id = 1`
    ).run(
      nextSettings.autoLockMinutes,
      nextSettings.appearance,
      nextSettings.gridDensity,
      nextSettings.brandLogo,
      now
    );
  });

  tx();

  res.json({
    apps: listAppsByVisibility(false),
    categories: listCategories(),
    settings: nextSettings,
    hasVaultKeyphrase: hasVaultKey,
  });
});

// --- Frontend Serving ---

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Yosi HQ listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
