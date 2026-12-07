import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  encryptSensitive,
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
  verifyPlaintextConstantTime,
} from './server/crypto.ts';
import {
  db,
  getSettings,
  getVaultKeyphraseHash,
  hasVaultKeyphrase,
  listApps,
  listCategories,
  updateSettings,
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
const isProd = process.env.NODE_ENV === 'production';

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

// Simple in-memory rate limiter for auth attempts
const authAttempts = new Map<string, { count: number; resetAt: number }>();

function checkAuthRateLimit(req: Request, res: Response): boolean {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (entry && now < entry.resetAt) {
    if (entry.count >= 8) {
      const waitSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.status(429).json({
        error: `Too many password attempts. Try again in ${waitSeconds}s.`,
        retryAfterSeconds: waitSeconds,
      });
      return false;
    }
    entry.count += 1;
  } else {
    authAttempts.set(key, { count: 1, resetAt: now + 60_000 });
  }
  return true;
}

function clearAuthRateLimit(req: Request) {
  const key = req.ip || 'unknown';
  authAttempts.delete(key);
}

function getEnvMasterPassword(): string | null {
  const val = process.env.MASTER_PASSWORD;
  if (typeof val === 'string' && val.trim().length > 0) {
    return val;
  }
  return null;
}

function getStoredPasswordHash(): string | null {
  const row = db.prepare('SELECT password_hash FROM auth_config WHERE id = 1').get() as
    | { password_hash: string }
    | undefined;
  return row ? row.password_hash : null;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token || null;
}

function createSession(): { token: string } {
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const maxSessionMs = 24 * 60 * 60 * 1000;

  // Prune expired sessions
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  db.prepare(
    'INSERT INTO sessions (token_hash, expires_at, last_activity_at, created_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash, now + maxSessionMs, now, now);

  return { token };
}

function validateSessionToken(token: string): boolean {
  const tokenHash = hashSessionToken(token);
  const now = Date.now();
  const row = db
    .prepare('SELECT token_hash, expires_at, last_activity_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash) as
    | { token_hash: string; expires_at: number; last_activity_at: number }
    | undefined;

  if (!row) return false;
  if (now > row.expires_at) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return false;
  }

  const settings = getSettings();
  if (settings.autoLockMinutes > 0) {
    const idleLimitMs = settings.autoLockMinutes * 60 * 1000;
    if (now - row.last_activity_at > idleLimitMs) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return false;
    }
  }

  db.prepare('UPDATE sessions SET last_activity_at = ? WHERE token_hash = ?').run(now, tokenHash);
  return true;
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!token || !validateSessionToken(token)) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  next();
}

function extractVaultToken(req: Request): string | null {
  const header = req.headers['x-vault-token'];
  if (typeof header !== 'string') return null;
  const trimmed = header.trim();
  return trimmed || null;
}

function createVaultSession(sessionToken: string): string {
  const vaultToken = generateSessionToken();
  const tokenHash = hashSessionToken(vaultToken);
  const sessionTokenHash = hashSessionToken(sessionToken);
  const now = Date.now();
  const maxVaultMs = 30 * 60 * 1000;

  db.prepare('DELETE FROM vault_sessions WHERE expires_at < ?').run(now);
  db.prepare(
    'INSERT INTO vault_sessions (token_hash, session_token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash, sessionTokenHash, now + maxVaultMs, now);

  return vaultToken;
}

function validateVaultToken(vaultToken: string | null, sessionToken: string | null): boolean {
  if (!vaultToken || !sessionToken) return false;
  const tokenHash = hashSessionToken(vaultToken);
  const sessionTokenHash = hashSessionToken(sessionToken);
  const now = Date.now();

  const row = db
    .prepare('SELECT token_hash, session_token_hash, expires_at FROM vault_sessions WHERE token_hash = ?')
    .get(tokenHash) as
    | { token_hash: string; session_token_hash: string; expires_at: number }
    | undefined;

  if (!row) return false;
  if (now > row.expires_at || row.session_token_hash !== sessionTokenHash) {
    db.prepare('DELETE FROM vault_sessions WHERE token_hash = ?').run(tokenHash);
    return false;
  }

  return true;
}

function requireVault(req: Request, res: Response, next: NextFunction) {
  const sessionToken = extractBearerToken(req);
  const vaultToken = extractVaultToken(req);
  if (!validateVaultToken(vaultToken, sessionToken)) {
    res.status(403).json({ error: 'Hidden Vault session required.' });
    return;
  }
  next();
}

function verifyMasterPasswordInput(password: string): boolean {
  const envPassword = getEnvMasterPassword();
  const storedHash = getStoredPasswordHash();
  return envPassword
    ? verifyPlaintextConstantTime(password, envPassword)
    : storedHash
      ? verifyPassword(password, storedHash)
      : false;
}

function sanitizeIconInput(iconType: unknown, iconValue: unknown): { iconType: IconType; iconValue: string } {
  const type = iconType === 'upload' || iconType === 'monogram' || iconType === 'favicon' ? iconType : 'favicon';
  const rawVal = typeof iconValue === 'string' ? iconValue.trim() : '';

  if (type === 'upload') {
    if (isValidUploadedIconDataUrl(rawVal) || validateExternalHttpUrl(rawVal)) {
      return { iconType: 'upload', iconValue: rawVal };
    }
    return { iconType: 'monogram', iconValue: '#4C8BF5' };
  }

  if (type === 'favicon') {
    if (isValidUploadedIconDataUrl(rawVal) || /^#[0-9a-fA-F]{6}$/.test(rawVal)) {
      return { iconType: 'favicon', iconValue: rawVal };
    }
    return { iconType: 'favicon', iconValue: '#4C8BF5' };
  }

  // monogram
  if (/^#[0-9a-fA-F]{6}$/.test(rawVal)) {
    return { iconType: 'monogram', iconValue: rawVal };
  }
  return { iconType: 'monogram', iconValue: '#4C8BF5' };
}

// --- Auth Routes ---

app.get('/api/auth/status', (req, res) => {
  const envManaged = getEnvMasterPassword() !== null;
  const hasStoredHash = getStoredPasswordHash() !== null;
  const initialized = envManaged || hasStoredHash;

  const token = extractBearerToken(req);
  const authenticated = initialized && token ? validateSessionToken(token) : false;

  res.json({
    initialized,
    authenticated,
    envManaged,
    brandLogo: getSettings().brandLogo,
  });
});

app.post('/api/auth/setup', (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;

  if (getEnvMasterPassword() !== null) {
    res.status(409).json({ error: 'Master password is managed by server environment configuration.' });
    return;
  }

  if (getStoredPasswordHash() !== null) {
    res.status(409).json({ error: 'Master password is already configured.' });
    return;
  }

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (password.length < 8 || password.length > 128) {
    res.status(400).json({ error: 'Master password must be between 8 and 128 characters.' });
    return;
  }

  const hash = hashPassword(password);
  const now = new Date().toISOString();

  const insertResult = db
    .prepare(
      `INSERT OR IGNORE INTO auth_config (id, password_hash, created_at, updated_at)
       VALUES (1, ?, ?, ?)`
    )
    .run(hash, now, now);

  if (insertResult.changes === 0) {
    res.status(409).json({ error: 'Master password is already configured.' });
    return;
  }

  clearAuthRateLimit(req);
  const { token } = createSession();
  res.status(201).json({ token, settings: getSettings() });
});

app.post('/api/auth/login', (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!password) {
    res.status(400).json({ error: 'Please enter your master password.' });
    return;
  }

  const envPassword = getEnvMasterPassword();
  const storedHash = getStoredPasswordHash();

  if (!envPassword && !storedHash) {
    res.status(400).json({ error: 'Master password has not been initialized yet.' });
    return;
  }

  const isValid = envPassword
    ? verifyPlaintextConstantTime(password, envPassword)
    : storedHash
      ? verifyPassword(password, storedHash)
      : false;

  if (!isValid) {
    res.status(401).json({ error: 'Incorrect master password.' });
    return;
  }

  clearAuthRateLimit(req);
  const { token } = createSession();
  res.json({ token, settings: getSettings() });
});

app.post('/api/auth/logout', (req, res) => {
  const token = extractBearerToken(req);
  if (token) {
    const sessionHash = hashSessionToken(token);
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sessionHash);
    db.prepare('DELETE FROM vault_sessions WHERE session_token_hash = ?').run(sessionHash);
  }
  res.json({ ok: true });
});

app.post('/api/auth/verify', requireAuth, (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;

  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!password) {
    res.status(400).json({ error: 'Please enter your master password.' });
    return;
  }

  if (!verifyMasterPasswordInput(password)) {
    res.status(401).json({ error: 'Incorrect master password.' });
    return;
  }

  clearAuthRateLimit(req);
  res.json({ verified: true });
});

app.post('/api/auth/change-password', requireAuth, (req, res) => {
  if (getEnvMasterPassword() !== null) {
    res.status(400).json({
      error: 'Master password is managed by the MASTER_PASSWORD environment secret.',
    });
    return;
  }

  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

  if (newPassword.length < 8 || newPassword.length > 128) {
    res.status(400).json({ error: 'New master password must be between 8 and 128 characters.' });
    return;
  }

  const storedHash = getStoredPasswordHash();
  if (!storedHash || !verifyPassword(currentPassword, storedHash)) {
    res.status(401).json({ error: 'Current password is incorrect.' });
    return;
  }

  const nextHash = hashPassword(newPassword);
  db.prepare('UPDATE auth_config SET password_hash = ?, updated_at = ? WHERE id = 1').run(
    nextHash,
    new Date().toISOString()
  );

  // Revoke all other sessions while keeping the current one active
  const currentToken = extractBearerToken(req);
  if (currentToken) {
    const currentHash = hashSessionToken(currentToken);
    db.prepare('DELETE FROM sessions WHERE token_hash != ?').run(currentHash);
    db.prepare('DELETE FROM vault_sessions WHERE session_token_hash != ?').run(currentHash);
  }

  res.json({ ok: true });
});

// --- Hidden Vault Routes ---

app.post('/api/vault/keyphrase', requireAuth, (req, res) => {
  const keyphrase = typeof req.body?.keyphrase === 'string' ? req.body.keyphrase.trim() : '';
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';

  if (keyphrase.length < 4 || keyphrase.length > 128) {
    res.status(400).json({ error: 'Vault keyphrase must be between 4 and 128 characters.' });
    return;
  }

  if (hasVaultKeyphrase()) {
    if (!currentPassword || !verifyMasterPasswordInput(currentPassword)) {
      res.status(401).json({ error: 'Enter your current master password to change the Vault keyphrase.' });
      return;
    }
  }

  const hash = hashPassword(keyphrase);
  const now = new Date().toISOString();

  // Ensure auth_config row 1 exists even if MASTER_PASSWORD env var is used
  const existingRow = db.prepare('SELECT id FROM auth_config WHERE id = 1').get();
  if (!existingRow) {
    db.prepare(
      `INSERT INTO auth_config (id, password_hash, vault_keyphrase_hash, created_at, updated_at)
       VALUES (1, '', ?, ?, ?)`
    ).run(hash, now, now);
  } else {
    db.prepare('UPDATE auth_config SET vault_keyphrase_hash = ?, updated_at = ? WHERE id = 1').run(
      hash,
      now
    );
  }

  res.json({ hasVaultKeyphrase: true });
});

app.post('/api/vault/check-keyphrase', requireAuth, (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;

  const phrase = typeof req.body?.phrase === 'string' ? req.body.phrase.trim() : '';
  const storedHash = getVaultKeyphraseHash();

  if (!phrase || !storedHash) {
    res.json({ matched: false });
    return;
  }

  const matched = verifyPassword(phrase, storedHash);
  if (matched) {
    clearAuthRateLimit(req);
  }
  res.json({ matched });
});

app.post('/api/vault/unlock', requireAuth, (req, res) => {
  if (!checkAuthRateLimit(req, res)) return;

  const phrase = typeof req.body?.phrase === 'string' ? req.body.phrase.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';

  const storedHash = getVaultKeyphraseHash();
  if (!storedHash || !phrase || !verifyPassword(phrase, storedHash)) {
    res.status(403).json({ error: 'Invalid vault keyphrase.' });
    return;
  }

  if (!password || !verifyMasterPasswordInput(password)) {
    res.status(401).json({ error: 'Incorrect master password.' });
    return;
  }

  const sessionToken = extractBearerToken(req);
  if (!sessionToken) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  clearAuthRateLimit(req);
  const vaultToken = createVaultSession(sessionToken);
  res.json({
    vaultToken,
    apps: listApps('hidden'),
  });
});

app.post('/api/vault/lock', requireAuth, (req, res) => {
  const vaultToken = extractVaultToken(req);
  if (vaultToken) {
    db.prepare('DELETE FROM vault_sessions WHERE token_hash = ?').run(hashSessionToken(vaultToken));
  }
  res.json({ ok: true });
});

app.get('/api/vault/apps', requireAuth, requireVault, (_req, res) => {
  res.json({ apps: listApps('hidden') });
});

// --- Protected Dashboard & App Routes ---

app.get('/api/dashboard', requireAuth, (_req, res) => {
  res.json({
    apps: listApps('visible'),
    categories: listCategories(),
    settings: getSettings(),
    hasVaultKeyphrase: hasVaultKeyphrase(),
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

app.post('/api/apps', requireAuth, async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : '';
  const isPinned = req.body?.isPinned === true ? 1 : 0;
  const isHidden = req.body?.isHidden === true ? 1 : 0;

  if (isHidden === 1 && !hasVaultKeyphrase()) {
    res.status(400).json({ error: 'Set a Hidden Vault keyphrase before hiding applications.' });
    return;
  }

  if (!name || name.length > 80) {
    res.status(400).json({ error: 'Application name must be between 1 and 80 characters.' });
    return;
  }

  const parsedUrl = validateExternalHttpUrl(rawUrl);
  if (!parsedUrl) {
    res.status(400).json({ error: 'Please enter a valid http:// or https:// website URL.' });
    return;
  }

  let categoryId: string | null = null;
  let isAgencyCategory = false;
  if (typeof req.body?.categoryId === 'string' && req.body.categoryId.trim()) {
    const cat = db.prepare('SELECT id, name FROM categories WHERE id = ?').get(req.body.categoryId.trim()) as
      | { id: string; name: string }
      | undefined;
    if (cat) {
      categoryId = cat.id;
      isAgencyCategory = cat.name.trim().toLowerCase() === 'agency';
    }
  }

  const requirePassword = isAgencyCategory || req.body?.requirePassword === true ? 1 : 0;

  let { iconType, iconValue } = sanitizeIconInput(req.body?.iconType, req.body?.iconValue);

  if (iconType === 'favicon' && !iconValue.startsWith('data:image/')) {
    const fetched = await fetchSiteFaviconDataUrl(parsedUrl.toString());
    if (fetched) {
      iconValue = fetched;
    }
  }

  const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) as maxSort FROM apps').get() as {
    maxSort: number;
  };
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  db.prepare(
    `INSERT INTO apps (id, name, url, icon_type, icon_value, category_id, description, is_pinned, require_password, is_hidden, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    name,
    encryptSensitive(parsedUrl.toString()),
    iconType,
    encryptSensitive(iconValue),
    categoryId,
    encryptSensitive(description),
    isPinned,
    requirePassword,
    isHidden,
    maxSort.maxSort + 1,
    now,
    now
  );

  res.status(201).json({
    app: {
      id,
      name,
      url: parsedUrl.toString(),
      iconType,
      iconValue,
      categoryId,
      description,
      isPinned: isPinned === 1,
      requirePassword: requirePassword === 1,
      isHidden: isHidden === 1,
      sortOrder: maxSort.maxSort + 1,
      createdAt: now,
      updatedAt: now,
    },
  });
});

app.put('/api/apps/:id', requireAuth, async (req, res) => {
  const id = req.params.id;
  const existing = db.prepare('SELECT * FROM apps WHERE id = ?').get(id) as
    | { id: string; is_hidden: number; sort_order: number; created_at: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }

  const sessionToken = extractBearerToken(req);
  const vaultToken = extractVaultToken(req);
  if (existing.is_hidden === 1 && !validateVaultToken(vaultToken, sessionToken)) {
    res.status(403).json({ error: 'Hidden Vault session required to modify hidden applications.' });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : '';
  const isPinned = req.body?.isPinned === true ? 1 : 0;
  const isHidden =
    typeof req.body?.isHidden === 'boolean' ? (req.body.isHidden ? 1 : 0) : existing.is_hidden;

  if (isHidden === 1 && !hasVaultKeyphrase()) {
    res.status(400).json({ error: 'Set a Hidden Vault keyphrase before hiding applications.' });
    return;
  }

  if (!name || name.length > 80) {
    res.status(400).json({ error: 'Application name must be between 1 and 80 characters.' });
    return;
  }

  const parsedUrl = validateExternalHttpUrl(rawUrl);
  if (!parsedUrl) {
    res.status(400).json({ error: 'Please enter a valid http:// or https:// website URL.' });
    return;
  }

  let categoryId: string | null = null;
  let isAgencyCategory = false;
  if (typeof req.body?.categoryId === 'string' && req.body.categoryId.trim()) {
    const cat = db.prepare('SELECT id, name FROM categories WHERE id = ?').get(req.body.categoryId.trim()) as
      | { id: string; name: string }
      | undefined;
    if (cat) {
      categoryId = cat.id;
      isAgencyCategory = cat.name.trim().toLowerCase() === 'agency';
    }
  }

  const requirePassword = isAgencyCategory || req.body?.requirePassword === true ? 1 : 0;

  let { iconType, iconValue } = sanitizeIconInput(req.body?.iconType, req.body?.iconValue);
  if (iconType === 'favicon' && !iconValue.startsWith('data:image/') && req.body?.refreshFavicon === true) {
    const fetched = await fetchSiteFaviconDataUrl(parsedUrl.toString());
    if (fetched) {
      iconValue = fetched;
    }
  }

  const now = new Date().toISOString();

  db.prepare(
    `UPDATE apps
     SET name = ?, url = ?, icon_type = ?, icon_value = ?, category_id = ?, description = ?, is_pinned = ?, require_password = ?, is_hidden = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    name,
    encryptSensitive(parsedUrl.toString()),
    iconType,
    encryptSensitive(iconValue),
    categoryId,
    encryptSensitive(description),
    isPinned,
    requirePassword,
    isHidden,
    now,
    id
  );

  res.json({
    app: {
      id,
      name,
      url: parsedUrl.toString(),
      iconType,
      iconValue,
      categoryId,
      description,
      isPinned: isPinned === 1,
      requirePassword: requirePassword === 1,
      isHidden: isHidden === 1,
      sortOrder: existing.sort_order,
      createdAt: existing.created_at,
      updatedAt: now,
    },
  });
});

app.patch('/api/apps/reorder', requireAuth, (req, res) => {
  const orderedIds = Array.isArray(req.body?.orderedIds)
    ? req.body.orderedIds.filter((item: unknown): item is string => typeof item === 'string')
    : [];
  const scope = req.body?.scope === 'vault' ? 'vault' : 'visible';

  const sessionToken = extractBearerToken(req);
  const vaultToken = extractVaultToken(req);
  if (scope === 'vault' && !validateVaultToken(vaultToken, sessionToken)) {
    res.status(403).json({ error: 'Hidden Vault session required.' });
    return;
  }

  const updateStmt = db.prepare('UPDATE apps SET sort_order = ? WHERE id = ? AND is_hidden = ?');
  const hiddenFlag = scope === 'vault' ? 1 : 0;
  const tx = db.transaction((ids: string[]) => {
    ids.forEach((appId, index) => {
      updateStmt.run(index, appId, hiddenFlag);
    });
  });

  tx(orderedIds);
  res.json({ apps: listApps(scope === 'vault' ? 'hidden' : 'visible') });
});

app.patch('/api/apps/:id/pin', requireAuth, (req, res) => {
  const id = req.params.id;
  const row = db.prepare('SELECT is_pinned, is_hidden FROM apps WHERE id = ?').get(id) as
    | { is_pinned: number; is_hidden: number }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }
  const sessionToken = extractBearerToken(req);
  const vaultToken = extractVaultToken(req);
  if (row.is_hidden === 1 && !validateVaultToken(vaultToken, sessionToken)) {
    res.status(403).json({ error: 'Hidden Vault session required.' });
    return;
  }
  const nextPinned = row.is_pinned === 1 ? 0 : 1;
  db.prepare('UPDATE apps SET is_pinned = ?, updated_at = ? WHERE id = ?').run(
    nextPinned,
    new Date().toISOString(),
    id
  );
  res.json({ isPinned: nextPinned === 1 });
});

app.delete('/api/apps/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT is_hidden FROM apps WHERE id = ?').get(req.params.id) as
    | { is_hidden: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Application not found.' });
    return;
  }
  const sessionToken = extractBearerToken(req);
  const vaultToken = extractVaultToken(req);
  if (existing.is_hidden === 1 && !validateVaultToken(vaultToken, sessionToken)) {
    res.status(403).json({ error: 'Hidden Vault session required to delete hidden applications.' });
    return;
  }
  db.prepare('DELETE FROM apps WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// --- Categories Routes ---

app.post('/api/categories', requireAuth, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 40) {
    res.status(400).json({ error: 'Category name must be between 1 and 40 characters.' });
    return;
  }

  const existing = db.prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?)').get(name);
  if (existing) {
    res.status(409).json({ error: 'A category with this name already exists.' });
    return;
  }

  const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), -1) as maxSort FROM categories').get() as {
    maxSort: number;
  };
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();

  db.prepare('INSERT INTO categories (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)').run(
    id,
    name,
    maxSort.maxSort + 1,
    createdAt
  );

  res.status(201).json({
    category: {
      id,
      name,
      sortOrder: maxSort.maxSort + 1,
      createdAt,
    },
  });
});

app.put('/api/categories/:id', requireAuth, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 40) {
    res.status(400).json({ error: 'Category name must be between 1 and 40 characters.' });
    return;
  }

  const duplicate = db
    .prepare('SELECT id FROM categories WHERE LOWER(name) = LOWER(?) AND id != ?')
    .get(name, req.params.id);
  if (duplicate) {
    res.status(409).json({ error: 'A category with this name already exists.' });
    return;
  }

  const result = db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(name, req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }

  if (name.toLowerCase() === 'agency') {
    db.prepare('UPDATE apps SET require_password = 1 WHERE category_id = ?').run(req.params.id);
  }

  res.json({ categories: listCategories() });
});

app.delete('/api/categories/:id', requireAuth, (req, res) => {
  const result = db.prepare('DELETE FROM categories WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }
  res.json({ categories: listCategories(), apps: listApps('visible') });
});

// --- Settings, Backup & Restore ---

app.put('/api/settings', requireAuth, (req, res) => {
  const updated = updateSettings({
    autoLockMinutes: req.body?.autoLockMinutes,
    appearance: req.body?.appearance as AppearanceTheme | undefined,
    gridDensity: req.body?.gridDensity as GridDensity | undefined,
    brandLogo: typeof req.body?.brandLogo === 'string' ? req.body.brandLogo : undefined,
  });
  res.json({ settings: updated });
});

app.get('/api/backup', requireAuth, (req, res) => {
  const includeHidden = validateVaultToken(extractVaultToken(req), extractBearerToken(req));
  res.json({
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: getSettings(),
    categories: listCategories(),
    apps: listApps(includeHidden ? 'all' : 'visible'),
  });
});

app.post('/api/restore', requireAuth, (req, res) => {
  const payload = req.body;
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.apps) || !Array.isArray(payload.categories)) {
    res.status(400).json({ error: 'Invalid backup file format.' });
    return;
  }

  const now = new Date().toISOString();
  const validCategoryIds = new Set<string>();

  const normalizedCategories: Array<{ id: string; name: string; sortOrder: number; createdAt: string }> = [];
  const seenNames = new Set<string>();

  for (let i = 0; i < payload.categories.length; i += 1) {
    const raw = payload.categories[i];
    if (!raw || typeof raw.name !== 'string') continue;
    const name = raw.name.trim().slice(0, 40);
    if (!name || seenNames.has(name.toLowerCase())) continue;
    seenNames.add(name.toLowerCase());
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : crypto.randomUUID();
    validCategoryIds.add(id);
    normalizedCategories.push({
      id,
      name,
      sortOrder: typeof raw.sortOrder === 'number' ? raw.sortOrder : i,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
    });
  }

  const agencyCategoryIds = new Set(
    normalizedCategories
      .filter((c) => c.name.trim().toLowerCase() === 'agency')
      .map((c) => c.id)
  );

  const normalizedApps: Array<{
    id: string;
    name: string;
    url: string;
    iconType: IconType;
    iconValue: string;
    categoryId: string | null;
    description: string;
    isPinned: number;
    requirePassword: number;
    isHidden: number;
    sortOrder: number;
    createdAt: string;
    updatedAt: string;
  }> = [];

  for (let i = 0; i < payload.apps.length; i += 1) {
    const raw = payload.apps[i];
    if (!raw || typeof raw.name !== 'string' || typeof raw.url !== 'string') continue;
    const name = raw.name.trim().slice(0, 80);
    const parsedUrl = validateExternalHttpUrl(raw.url);
    if (!name || !parsedUrl) continue;

    const { iconType, iconValue } = sanitizeIconInput(raw.iconType, raw.iconValue);
    const categoryId =
      typeof raw.categoryId === 'string' && validCategoryIds.has(raw.categoryId) ? raw.categoryId : null;
    const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 240) : '';
    const isAgency = categoryId ? agencyCategoryIds.has(categoryId) : false;

    normalizedApps.push({
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : crypto.randomUUID(),
      name,
      url: parsedUrl.toString(),
      iconType,
      iconValue,
      categoryId,
      description,
      isPinned: raw.isPinned ? 1 : 0,
      requirePassword: isAgency || raw.requirePassword ? 1 : 0,
      isHidden: raw.isHidden && hasVaultKeyphrase() ? 1 : 0,
      sortOrder: typeof raw.sortOrder === 'number' ? raw.sortOrder : i,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : now,
      updatedAt: now,
    });
  }

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM apps').run();
    db.prepare('DELETE FROM categories').run();

    const insertCat = db.prepare(
      'INSERT INTO categories (id, name, sort_order, created_at) VALUES (?, ?, ?, ?)'
    );
    for (const cat of normalizedCategories) {
      insertCat.run(cat.id, cat.name, cat.sortOrder, cat.createdAt);
    }

    const insertApp = db.prepare(
      `INSERT INTO apps (id, name, url, icon_type, icon_value, category_id, description, is_pinned, require_password, is_hidden, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const item of normalizedApps) {
      insertApp.run(
        item.id,
        item.name,
        encryptSensitive(item.url),
        item.iconType,
        encryptSensitive(item.iconValue),
        item.categoryId,
        encryptSensitive(item.description),
        item.isPinned,
        item.requirePassword,
        item.isHidden,
        item.sortOrder,
        item.createdAt,
        item.updatedAt
      );
    }

    if (payload.settings && typeof payload.settings === 'object') {
      updateSettings(payload.settings);
    }
  });

  tx();

  res.json({
    apps: listApps('visible'),
    categories: listCategories(),
    settings: getSettings(),
    hasVaultKeyphrase: hasVaultKeyphrase(),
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
