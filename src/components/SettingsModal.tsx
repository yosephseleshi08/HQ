import {
  Check,
  Download,
  Eye,
  EyeOff,
  FolderKanban,
  ImagePlus,
  KeyRound,
  Link2,
  Palette,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import type {
  AppearanceTheme,
  Category,
  GridDensity,
  LauncherApp,
  LauncherSettings,
} from '../types';
import { BrandLogo } from './BrandLogo';

const DEFAULT_RIDGE_LOGO_URL = 'https://i.ibb.co/8Dp46NRW/asset-17964221518582sebzodpu.jpg';

interface SettingsModalProps {
  hasVaultKeyphrase: boolean;
  hasLegacyData?: boolean;
  settings: LauncherSettings;
  categories: Category[];
  apps: LauncherApp[];
  onClose: () => void;
  onSettingsUpdated: (settings: LauncherSettings) => void;
  onCategoriesUpdated: (
    categories: Category[],
    visibleApps?: LauncherApp[],
    vaultApps?: LauncherApp[]
  ) => void;
  onRestored: (
    apps: LauncherApp[],
    categories: Category[],
    settings: LauncherSettings,
    hasVaultKeyphrase?: boolean,
    hasLegacyData?: boolean
  ) => void;
  onVaultKeyphraseConfigured: () => void;
}

type SettingsTab = 'security' | 'appearance' | 'categories' | 'backup';

const VAULT_AUTO_EXIT_OPTIONS = [
  { label: '2 minutes', value: 2 },
  { label: '5 minutes', value: 5 },
  { label: '15 minutes', value: 15 },
  { label: '30 minutes', value: 30 },
  { label: 'Manual only', value: 0 },
];

const THEME_OPTIONS: Array<{ id: AppearanceTheme; label: string; swatch: string }> = [
  { id: 'obsidian', label: 'Obsidian', swatch: '#090A0D' },
  { id: 'midnight', label: 'Midnight', swatch: '#070B14' },
  { id: 'graphite', label: 'Graphite', swatch: '#111214' },
  { id: 'daylight', label: 'Daylight', swatch: '#F6F7F9' },
];

export function SettingsModal({
  hasVaultKeyphrase,
  hasLegacyData = false,
  settings,
  categories,
  apps,
  onClose,
  onSettingsUpdated,
  onCategoriesUpdated,
  onRestored,
  onVaultKeyphraseConfigured,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('security');
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  // Hidden Vault password state
  const [currentVaultPassword, setCurrentVaultPassword] = useState('');
  const [vaultKeyphrase, setVaultKeyphrase] = useState('');
  const [showVaultKeyphrase, setShowVaultKeyphrase] = useState(false);
  const [vaultMsg, setVaultMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [savingVaultPhrase, setSavingVaultPhrase] = useState(false);

  // Legacy data migration state (only shown if previous master-password data exists)
  const [legacyPassword, setLegacyPassword] = useState('');
  const [legacyVaultPassword, setLegacyVaultPassword] = useState('');
  const [legacyMsg, setLegacyMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [migratingLegacy, setMigratingLegacy] = useState(false);

  // Categories state
  const [newCatName, setNewCatName] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [catError, setCatError] = useState<string | null>(null);

  // Appearance / Logo state
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const [logoUrlInput, setLogoUrlInput] = useState(settings.brandLogo || '');
  const [logoMsg, setLogoMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Backup/Restore state
  const [pendingRestore, setPendingRestore] = useState<unknown | null>(null);
  const [backupMsg, setBackupMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  async function handleSaveVaultKeyphrase(e: FormEvent) {
    e.preventDefault();
    setVaultMsg(null);
    const trimmed = vaultKeyphrase.trim();
    if (trimmed.length < 4 || trimmed.length > 128) {
      setVaultMsg({ type: 'err', text: 'Password must be between 4 and 128 characters.' });
      return;
    }
    if (hasVaultKeyphrase && !currentVaultPassword.trim()) {
      setVaultMsg({
        type: 'err',
        text: 'Enter your current Hidden Vault password to change it.',
      });
      return;
    }

    setSavingVaultPhrase(true);
    try {
      await api.setVaultKeyphrase(
        trimmed,
        hasVaultKeyphrase ? currentVaultPassword : undefined
      );
      setVaultKeyphrase('');
      setCurrentVaultPassword('');
      onVaultKeyphraseConfigured();
      setVaultMsg({
        type: 'ok',
        text: hasVaultKeyphrase
          ? 'Hidden Vault password updated. Search it and press Enter to open.'
          : 'Hidden Vault password saved. Search it and press Enter to open.',
      });
    } catch (err) {
      setVaultMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Unable to save Hidden Vault password.',
      });
    } finally {
      setSavingVaultPhrase(false);
    }
  }

  async function handleMigrateLegacy(e: FormEvent) {
    e.preventDefault();
    setLegacyMsg(null);
    if (!legacyPassword) {
      setLegacyMsg({ type: 'err', text: 'Enter your previous master password.' });
      return;
    }
    setMigratingLegacy(true);
    try {
      const migrated = await api.migrateLegacyData(
        legacyPassword,
        legacyVaultPassword.trim() || undefined
      );
      setLegacyPassword('');
      setLegacyVaultPassword('');
      onRestored(
        migrated.apps,
        migrated.categories,
        migrated.settings,
        migrated.hasVaultKeyphrase,
        migrated.hasLegacyData
      );
      setLegacyMsg({ type: 'ok', text: 'Previous applications imported successfully.' });
    } catch (err) {
      setLegacyMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Unable to migrate previous data.',
      });
    } finally {
      setMigratingLegacy(false);
    }
  }

  async function handleUpdateSettings(partial: Partial<LauncherSettings>) {
    try {
      const { settings: updated } = await api.updateSettings(partial);
      onSettingsUpdated(updated);
      return updated;
    } catch (err) {
      if (err instanceof ApiError) {
        setLogoMsg({ type: 'err', text: err.message });
      }
      return null;
    }
  }

  async function handleApplyLogoUrl(e: FormEvent) {
    e.preventDefault();
    setLogoMsg(null);
    const trimmed = logoUrlInput.trim();
    if (!trimmed) {
      await handleUpdateSettings({ brandLogo: '' });
      setLogoMsg({ type: 'ok', text: 'Reverted to default Yosi mark.' });
      return;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setLogoMsg({ type: 'err', text: 'Logo URL must start with http:// or https://' });
        return;
      }
      const updated = await handleUpdateSettings({ brandLogo: parsed.toString() });
      if (updated) {
        setLogoUrlInput(updated.brandLogo);
        setLogoMsg({ type: 'ok', text: 'Brand logo updated.' });
      }
    } catch {
      setLogoMsg({ type: 'err', text: 'Enter a valid image URL.' });
    }
  }

  function handleLogoFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setLogoMsg(null);

    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    if (!allowed.includes(file.type)) {
      setLogoMsg({ type: 'err', text: 'Please upload a PNG, JPG, WebP, or GIF image.' });
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = async () => {
        const canvas = document.createElement('canvas');
        const size = 256;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Center-crop square cover for crisp square header logo
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);

        let dataUrl = canvas.toDataURL('image/png');
        if (dataUrl.length > 450_000) {
          dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        }
        const updated = await handleUpdateSettings({ brandLogo: dataUrl });
        if (updated) {
          setLogoUrlInput('');
          setLogoMsg({ type: 'ok', text: 'Uploaded logo saved.' });
        }
      };
      if (typeof reader.result === 'string') {
        img.src = reader.result;
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleAddCategory(e: FormEvent) {
    e.preventDefault();
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    setCatError(null);
    try {
      const { category } = await api.createCategory(trimmed);
      onCategoriesUpdated([...categories, category]);
      setNewCatName('');
    } catch (err) {
      setCatError(err instanceof ApiError ? err.message : 'Unable to add category.');
    }
  }

  async function handleSaveCategoryEdit(id: string) {
    const trimmed = editingCatName.trim();
    if (!trimmed) return;
    setCatError(null);
    try {
      const { categories: next } = await api.updateCategory(id, trimmed);
      onCategoriesUpdated(next);
      setEditingCatId(null);
    } catch (err) {
      setCatError(err instanceof ApiError ? err.message : 'Unable to rename category.');
    }
  }

  async function handleDeleteCategory(id: string) {
    setCatError(null);
    try {
      const result = await api.deleteCategory(id);
      onCategoriesUpdated(result.categories, result.apps, result.vaultApps);
    } catch (err) {
      setCatError(err instanceof ApiError ? err.message : 'Unable to delete category.');
    }
  }

  function triggerDownload(filename: string, content: string, mimeType: string) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function handleDownloadBackup() {
    setBackupMsg(null);
    try {
      const data = await api.getBackup();
      const dateStr = new Date().toISOString().slice(0, 10);
      triggerDownload(
        `yosi-hq-backup-${dateStr}.json`,
        JSON.stringify(data, null, 2),
        'application/json'
      );
      setBackupMsg({ type: 'ok', text: 'Backup downloaded.' });
    } catch {
      setBackupMsg({ type: 'err', text: 'Failed to export backup.' });
    }
  }

  function handleExportCsv() {
    const catMap = new Map(categories.map((c) => [c.id, c.name]));
    const escapeCsv = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const rows = [
      ['Name', 'URL', 'Category', 'Pinned', 'Description'].join(','),
      ...apps.map((app) =>
        [
          escapeCsv(app.name),
          escapeCsv(app.url),
          escapeCsv(app.categoryId ? catMap.get(app.categoryId) || '' : ''),
          app.isPinned ? 'Yes' : 'No',
          escapeCsv(app.description || ''),
        ].join(',')
      ),
    ];
    const dateStr = new Date().toISOString().slice(0, 10);
    triggerDownload(`yosi-hq-apps-${dateStr}.csv`, rows.join('\n'), 'text/csv;charset=utf-8');
    setBackupMsg({ type: 'ok', text: 'Application list exported as CSV.' });
  }

  function handleExportJsonList() {
    const catMap = new Map(categories.map((c) => [c.id, c.name]));
    const exportList = apps.map((app) => ({
      name: app.name,
      url: app.url,
      category: app.categoryId ? catMap.get(app.categoryId) || null : null,
      description: app.description || null,
      pinned: app.isPinned,
    }));
    const dateStr = new Date().toISOString().slice(0, 10);
    triggerDownload(
      `yosi-hq-apps-${dateStr}.json`,
      JSON.stringify(exportList, null, 2),
      'application/json'
    );
    setBackupMsg({ type: 'ok', text: 'Application list exported as JSON.' });
  }

  function handleSelectRestoreFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupMsg(null);

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (!parsed || !Array.isArray(parsed.apps) || !Array.isArray(parsed.categories)) {
          setBackupMsg({ type: 'err', text: 'Invalid Yosi HQ backup file.' });
          return;
        }
        setPendingRestore(parsed);
      } catch {
        setBackupMsg({ type: 'err', text: 'Could not parse JSON backup file.' });
      }
    };
    reader.readAsText(file);
  }

  async function handleConfirmRestore() {
    if (!pendingRestore) return;
    setRestoring(true);
    setBackupMsg(null);
    try {
      const restored = await api.restoreBackup(pendingRestore);
      onRestored(restored.apps, restored.categories, restored.settings);
      setPendingRestore(null);
      setBackupMsg({ type: 'ok', text: 'Applications and categories restored.' });
    } catch (err) {
      setBackupMsg({
        type: 'err',
        text: err instanceof ApiError ? err.message : 'Restore failed.',
      });
    } finally {
      setRestoring(false);
    }
  }

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof KeyRound }> = [
    { id: 'security', label: 'Security', icon: KeyRound },
    { id: 'appearance', label: 'Appearance', icon: Palette },
    { id: 'categories', label: 'Categories', icon: FolderKanban },
    { id: 'backup', label: 'Backup & Export', icon: Download },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-xl border border-[var(--rhq-border)] bg-[var(--rhq-surface)] text-[var(--rhq-text)] shadow-2xl overflow-hidden flex flex-col max-h-[86vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--rhq-border)] shrink-0">
          <h2 id="settings-modal-title" className="text-base font-semibold">
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1.5 rounded-lg text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] hover:bg-[var(--rhq-surface-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 px-6 pt-3 border-b border-[var(--rhq-border)] overflow-x-auto shrink-0">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-3 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-[var(--rhq-accent)] text-[var(--rhq-text)]'
                    : 'border-transparent text-[var(--rhq-text-secondary)] hover:text-[var(--rhq-text)]'
                }`}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          {/* SECURITY TAB */}
          {activeTab === 'security' && (
            <div className="space-y-8">
              <section className="space-y-4">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">Hidden Vault Password</h3>
                    <span
                      className={`text-xs font-medium ${
                        hasVaultKeyphrase ? 'text-emerald-400' : 'text-[var(--rhq-text-muted)]'
                      }`}
                    >
                      {hasVaultKeyphrase ? 'Configured' : 'Not configured'}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                    Normal apps open directly with no password. Type this unique password in the search bar and press Enter to open your Hidden Vault.
                  </p>
                </div>

                <form onSubmit={handleSaveVaultKeyphrase} className="space-y-3 max-w-sm">
                  {hasVaultKeyphrase && (
                    <input
                      type="password"
                      value={currentVaultPassword}
                      onChange={(e) => setCurrentVaultPassword(e.target.value)}
                      placeholder="Current Hidden Vault password"
                      required
                      autoComplete="off"
                      className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
                    />
                  )}

                  <div className="relative">
                    <input
                      type={showVaultKeyphrase ? 'text' : 'password'}
                      value={vaultKeyphrase}
                      onChange={(e) => setVaultKeyphrase(e.target.value)}
                      placeholder={
                        hasVaultKeyphrase
                          ? 'New unique password (min 4 characters)'
                          : 'Create unique password (min 4 characters)'
                      }
                      required
                      autoComplete="off"
                      className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 pr-10 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowVaultKeyphrase((prev) => !prev)}
                      aria-label={showVaultKeyphrase ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] cursor-pointer"
                    >
                      {showVaultKeyphrase ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>

                  {vaultMsg && (
                    <p
                      className={`text-xs font-medium ${
                        vaultMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'
                      }`}
                    >
                      {vaultMsg.text}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={savingVaultPhrase}
                    className="px-4 py-2 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
                  >
                    {savingVaultPhrase
                      ? 'Saving...'
                      : hasVaultKeyphrase
                        ? 'Update vault password'
                        : 'Save vault password'}
                  </button>
                </form>
              </section>

              <div className="border-t border-[var(--rhq-border)]" />

              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold">Hidden Vault Auto-Return</h3>
                  <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                    Automatically exit the Hidden Vault and return to the main page after inactivity. Your main launcher never locks.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {VAULT_AUTO_EXIT_OPTIONS.map((opt) => {
                    const selected = settings.autoLockMinutes === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => handleUpdateSettings({ autoLockMinutes: opt.value })}
                        className={`px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                          selected
                            ? 'border-[var(--rhq-accent)] bg-[var(--rhq-accent-soft)] text-[var(--rhq-text)]'
                            : 'border-[var(--rhq-border)] bg-[var(--rhq-bg)] text-[var(--rhq-text-secondary)] hover:border-[var(--rhq-border-hover)]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </section>

              {hasLegacyData && (
                <>
                  <div className="border-t border-[var(--rhq-border)]" />
                  <section className="space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold">Import Previous Saved Apps</h3>
                      <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                        We detected apps saved under the previous master-password setup. Enter that old password once to bring them over.
                      </p>
                    </div>
                    <form onSubmit={handleMigrateLegacy} className="space-y-3 max-w-sm">
                      <input
                        type="password"
                        value={legacyPassword}
                        onChange={(e) => setLegacyPassword(e.target.value)}
                        placeholder="Previous master password"
                        required
                        autoComplete="off"
                        className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
                      />
                      <input
                        type="password"
                        value={legacyVaultPassword}
                        onChange={(e) => setLegacyVaultPassword(e.target.value)}
                        placeholder={
                          hasVaultKeyphrase
                            ? 'Current vault password (only if importing hidden apps)'
                            : 'New vault password for hidden apps (optional)'
                        }
                        autoComplete="off"
                        className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
                      />
                      {legacyMsg && (
                        <p
                          className={`text-xs font-medium ${
                            legacyMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {legacyMsg.text}
                        </p>
                      )}
                      <button
                        type="submit"
                        disabled={migratingLegacy}
                        className="px-4 py-2 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-semibold text-[var(--rhq-text)] transition-colors disabled:opacity-60 cursor-pointer"
                      >
                        {migratingLegacy ? 'Importing...' : 'Import previous apps'}
                      </button>
                    </form>
                  </section>
                </>
              )}
            </div>
          )}

          {/* APPEARANCE TAB */}
          {activeTab === 'appearance' && (
            <div className="space-y-8">
              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold">Dashboard Theme</h3>
                  <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                    Choose a surface palette for Yosi HQ.
                  </p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {THEME_OPTIONS.map((theme) => {
                    const active = settings.appearance === theme.id;
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => handleUpdateSettings({ appearance: theme.id })}
                        className={`flex items-center gap-2.5 p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                          active
                            ? 'border-[var(--rhq-accent)] bg-[var(--rhq-accent-soft)]'
                            : 'border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)]'
                        }`}
                      >
                        <span
                          className="w-5 h-5 rounded-md border border-white/20 shrink-0"
                          style={{ backgroundColor: theme.swatch }}
                        />
                        <span className="text-sm font-medium">{theme.label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <div className="border-t border-[var(--rhq-border)]" />

              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold">Grid Density</h3>
                  <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                    Adjust spacing and icon size across the application grid.
                  </p>
                </div>
                <div className="flex gap-3">
                  {(['comfortable', 'compact'] as GridDensity[]).map((density) => {
                    const active = settings.gridDensity === density;
                    return (
                      <button
                        key={density}
                        type="button"
                        onClick={() => handleUpdateSettings({ gridDensity: density })}
                        className={`px-4 py-2 rounded-lg border text-xs font-medium capitalize transition-colors cursor-pointer ${
                          active
                            ? 'border-[var(--rhq-accent)] bg-[var(--rhq-accent-soft)] text-[var(--rhq-text)]'
                            : 'border-[var(--rhq-border)] bg-[var(--rhq-bg)] text-[var(--rhq-text-secondary)] hover:border-[var(--rhq-border-hover)]'
                        }`}
                      >
                        {density}
                      </button>
                    );
                  })}
                </div>
              </section>
              <div className="border-t border-[var(--rhq-border)]" />

              <section className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold">Yosi HQ Brand Logo</h3>
                  <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                    Paste an image URL or upload a custom logo displayed in the header and lock screen.
                  </p>
                </div>

                <div className="flex items-center gap-4">
                  <BrandLogo logoUrl={settings.brandLogo} className="w-12 h-12 shrink-0" />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => logoInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium cursor-pointer"
                    >
                      <ImagePlus className="w-3.5 h-3.5" />
                      Upload Logo
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        setLogoMsg(null);
                        setLogoUrlInput(DEFAULT_RIDGE_LOGO_URL);
                        const updated = await handleUpdateSettings({ brandLogo: DEFAULT_RIDGE_LOGO_URL });
                        if (updated) setLogoMsg({ type: 'ok', text: 'Brand logo applied.' });
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      Use Default Logo
                    </button>

                    {settings.brandLogo && (
                      <button
                        type="button"
                        onClick={async () => {
                          setLogoMsg(null);
                          setLogoUrlInput('');
                          const updated = await handleUpdateSettings({ brandLogo: '' });
                          if (updated) setLogoMsg({ type: 'ok', text: 'Reset to default mark.' });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-[var(--rhq-text-secondary)] hover:text-[var(--rhq-text)] cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Reset
                      </button>
                    )}

                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      onChange={handleLogoFileUpload}
                      className="hidden"
                    />
                  </div>
                </div>

                <form onSubmit={handleApplyLogoUrl} className="flex gap-2">
                  <input
                    type="text"
                    value={logoUrlInput}
                    onChange={(e) => setLogoUrlInput(e.target.value)}
                    placeholder="https://example.com/logo.png"
                    className="flex-1 h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
                  />
                  <button
                    type="submit"
                    className="px-4 h-10 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold transition-colors cursor-pointer shrink-0"
                  >
                    Save URL
                  </button>
                </form>

                {logoMsg && (
                  <p
                    className={`text-xs font-medium ${
                      logoMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {logoMsg.text}
                  </p>
                )}
              </section>
            </div>
          )}

          {/* CATEGORIES TAB */}
          {activeTab === 'categories' && (
            <div className="space-y-5">
              <form onSubmit={handleAddCategory} className="flex gap-2">
                <input
                  type="text"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  placeholder="New category name"
                  maxLength={40}
                  className="flex-1 h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 px-4 h-10 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Category
                </button>
              </form>

              {catError && <p className="text-xs text-red-400 font-medium">{catError}</p>}

              <div className="divide-y divide-[var(--rhq-border)] rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)]">
                {categories.length === 0 ? (
                  <p className="p-4 text-xs text-[var(--rhq-text-muted)]">No categories created yet.</p>
                ) : (
                  categories.map((cat) => {
                    const count = apps.filter((a) => a.categoryId === cat.id).length;
                    const isEditing = editingCatId === cat.id;

                    return (
                      <div key={cat.id} className="flex items-center justify-between gap-3 px-4 py-3">
                        {isEditing ? (
                          <div className="flex-1 flex items-center gap-2">
                            <input
                              type="text"
                              value={editingCatName}
                              onChange={(e) => setEditingCatName(e.target.value)}
                              maxLength={40}
                              autoFocus
                              className="flex-1 h-8 rounded-md border border-[var(--rhq-accent)] bg-[var(--rhq-surface)] px-2.5 text-sm text-[var(--rhq-text)] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => handleSaveCategoryEdit(cat.id)}
                              aria-label="Save category name"
                              className="p-1.5 rounded-md text-emerald-400 hover:bg-[var(--rhq-surface-hover)] cursor-pointer"
                            >
                              <Check className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingCatId(null)}
                              aria-label="Cancel rename"
                              className="p-1.5 rounded-md text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] cursor-pointer"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="text-sm font-medium truncate">{cat.name}</span>
                              <span className="text-xs font-mono-tabular text-[var(--rhq-text-muted)]">
                                {count} {count === 1 ? 'app' : 'apps'}
                              </span>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingCatId(cat.id);
                                  setEditingCatName(cat.name);
                                }}
                                aria-label={`Rename ${cat.name}`}
                                className="p-1.5 rounded-md text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] hover:bg-[var(--rhq-surface-hover)] cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteCategory(cat.id)}
                                aria-label={`Delete ${cat.name}`}
                                className="p-1.5 rounded-md text-[var(--rhq-text-muted)] hover:text-red-400 hover:bg-[var(--rhq-danger-soft)] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {/* BACKUP & EXPORT TAB */}
          {activeTab === 'backup' && (
            <div className="space-y-6">
              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold">Full Backup & Restore</h3>
                  <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                    Save a portable snapshot of all applications, categories, custom icons, and settings.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={handleDownloadBackup}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Backup (JSON)
                  </button>

                  <button
                    type="button"
                    onClick={() => restoreInputRef.current?.click()}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Restore from Backup
                  </button>

                  <input
                    ref={restoreInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleSelectRestoreFile}
                    className="hidden"
                  />
                </div>

                {pendingRestore !== null && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-xs text-[var(--rhq-text)]">
                      Restoring will replace your current applications and categories with the backup file.
                    </p>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={handleConfirmRestore}
                        disabled={restoring}
                        className="px-3 py-1.5 rounded-md bg-[var(--rhq-accent)] text-[var(--rhq-accent-text)] text-xs font-semibold cursor-pointer"
                      >
                        {restoring ? 'Restoring...' : 'Confirm Restore'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingRestore(null)}
                        className="px-2.5 py-1.5 text-xs text-[var(--rhq-text-secondary)] hover:text-[var(--rhq-text)] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </section>

              <div className="border-t border-[var(--rhq-border)]" />

              <section className="space-y-3">
                <div>
                  <h3 className="text-sm font-semibold">Export Applications</h3>
                  <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                    Export your saved application names, URLs, and categories.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export CSV
                  </button>
                  <button
                    type="button"
                    onClick={handleExportJsonList}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export JSON List
                  </button>
                </div>
              </section>

              {backupMsg && (
                <p
                  className={`text-xs font-medium ${
                    backupMsg.type === 'ok' ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {backupMsg.text}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
