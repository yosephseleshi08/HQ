import { Eye, EyeOff, Globe, ImagePlus, Link2, Loader2, Lock, Pin, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import type { Category, IconType, LauncherApp } from '../types';
import { AppIcon } from './AppIcon';

interface AppModalProps {
  uid: string;
  hasVaultKeyphrase: boolean;
  defaultHidden?: boolean;
  nextSortOrder?: number;
  app: LauncherApp | null;
  categories: Category[];
  defaultCategoryId?: string | null;
  onClose: () => void;
  onSaved: (app: LauncherApp, isNew: boolean) => void;
  onDeleted: (appId: string) => void;
  onCategoryCreated: (category: Category) => void;
  onVaultKeyphraseConfigured?: () => void;
}

const MONOGRAM_SWATCHES = [
  '#4C8BF5',
  '#6366F1',
  '#10B981',
  '#E5A93C',
  '#EF4444',
  '#EC4899',
];

function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

export function AppModal({
  uid,
  hasVaultKeyphrase,
  defaultHidden = false,
  nextSortOrder = 0,
  app,
  categories,
  defaultCategoryId = null,
  onClose,
  onSaved,
  onDeleted,
  onCategoryCreated,
  onVaultKeyphraseConfigured,
}: AppModalProps) {
  const isEditing = Boolean(app);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [name, setName] = useState(app?.name || '');
  const [url, setUrl] = useState(app?.url || '');
  const [categoryId, setCategoryId] = useState<string>(app?.categoryId || defaultCategoryId || '');
  const [description, setDescription] = useState(app?.description || '');
  const [isPinned, setIsPinned] = useState<boolean>(app?.isPinned || false);
  const [requirePassword, setRequirePassword] = useState<boolean>(app?.requirePassword || false);
  const [isHidden, setIsHidden] = useState<boolean>(app?.isHidden ?? defaultHidden);
  const [inlineKeyphrase, setInlineKeyphrase] = useState('');
  const [showInlineKeyphrase, setShowInlineKeyphrase] = useState(false);
  const [iconType, setIconType] = useState<IconType>(app?.iconType || 'favicon');
  const [iconValue, setIconValue] = useState<string>(app?.iconValue || '#4C8BF5');

  const selectedCategory = categories.find((c) => c.id === categoryId);
  const isAgencyCategory = selectedCategory?.name.trim().toLowerCase() === 'agency';

  const [newCategoryName, setNewCategoryName] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [showIconUrlInput, setShowIconUrlInput] = useState(
    app?.iconType === 'upload' &&
      (app.iconValue.startsWith('http://') || app.iconValue.startsWith('https://'))
  );
  const [customIconUrl, setCustomIconUrl] = useState(
    app?.iconType === 'upload' &&
      (app.iconValue.startsWith('http://') || app.iconValue.startsWith('https://'))
      ? app.iconValue
      : ''
  );

  const [fetchingFavicon, setFetchingFavicon] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  async function handleFetchFavicon(targetUrl?: string) {
    const normalized = normalizeUrlInput(targetUrl ?? url);
    if (!normalized) return;

    setFetchingFavicon(true);
    setError(null);
    try {
      const { iconDataUrl } = await api.fetchFavicon(normalized);
      if (iconDataUrl) {
        setIconType('favicon');
        setIconValue(iconDataUrl);
      } else if (!isEditing) {
        setIconType('favicon');
      }
    } catch {
      // keep fallback quietly
    } finally {
      setFetchingFavicon(false);
    }
  }

  function handleFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
    if (!allowed.includes(file.type)) {
      setError('Please upload a PNG, JPG, WebP, or GIF image.');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const size = 128;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Fit inside 128x128 preserving aspect ratio
        const scale = Math.min(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);

        const dataUrl = canvas.toDataURL('image/png');
        setIconType('upload');
        setIconValue(dataUrl);
        setError(null);
      };
      if (typeof reader.result === 'string') {
        img.src = reader.result;
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleQuickCreateCategory() {
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    try {
      const { category } = await api.createCategory(uid, trimmed, categories);
      onCategoryCreated(category);
      setCategoryId(category.id);
      setNewCategoryName('');
      setAddingCategory(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create category.');
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    const normalizedUrl = normalizeUrlInput(url);

    if (!trimmedName) {
      setError('Enter an application name.');
      return;
    }

    try {
      const parsed = new URL(normalizedUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        setError('URL must start with http:// or https://');
        return;
      }
    } catch {
      setError('Enter a valid website URL (e.g. https://youtube.com).');
      return;
    }

    if (isHidden && !hasVaultKeyphrase) {
      const trimmedPhrase = inlineKeyphrase.trim();
      if (trimmedPhrase.length < 4 || trimmedPhrase.length > 128) {
        setError('Enter a secret Vault keyphrase (between 4 and 128 characters).');
        return;
      }
    }

    setSaving(true);
    try {
      if (isHidden && !hasVaultKeyphrase) {
        await api.setVaultKeyphrase(uid, inlineKeyphrase.trim());
        onVaultKeyphraseConfigured?.();
      }

      const payload = {
        name: trimmedName,
        url: normalizedUrl,
        iconType,
        iconValue,
        categoryId: categoryId || null,
        description: description.trim(),
        isPinned,
        requirePassword: isHidden ? false : isAgencyCategory || requirePassword,
        isHidden,
      };

      if (app) {
        const { app: updated } = await api.updateApp(uid, app, payload);
        onSaved(updated, false);
      } else {
        const { app: created } = await api.createApp(uid, {
          ...payload,
          nextSortOrder,
        });
        onSaved(created, true);
      }
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save application.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!app) return;
    setDeleting(true);
    try {
      await api.deleteApp(uid, app);
      onDeleted(app.id);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete application.');
      setDeleting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-[var(--rhq-border)] bg-[var(--rhq-surface)] text-[var(--rhq-text)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--rhq-border)]">
          <h2 id="app-modal-title" className="text-base font-semibold">
            {isEditing ? 'Edit Application' : 'Add Application'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] hover:bg-[var(--rhq-surface-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 max-h-[82vh] overflow-y-auto">
          {/* Icon preview & source selector */}
          <div className="flex items-center gap-4">
            <AppIcon
              name={name || 'App'}
              url={normalizeUrlInput(url)}
              iconType={iconType}
              iconValue={iconValue}
              size="lg"
            />
            <div className="flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleFetchFavicon()}
                  disabled={fetchingFavicon || !url.trim()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium text-[var(--rhq-text)] disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {fetchingFavicon ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Globe className="w-3.5 h-3.5" />
                  )}
                  Fetch website icon
                </button>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium text-[var(--rhq-text)] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  Upload icon
                </button>

                <button
                  type="button"
                  onClick={() => setShowIconUrlInput((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium text-[var(--rhq-text)] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  Image URL
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </div>

              {showIconUrlInput && (
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={customIconUrl}
                    onChange={(e) => setCustomIconUrl(e.target.value)}
                    placeholder="https://example.com/icon.png"
                    className="flex-1 min-w-0 h-8 rounded-md border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-2.5 text-xs text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const trimmed = customIconUrl.trim();
                      try {
                        const parsed = new URL(trimmed);
                        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                          setIconType('upload');
                          setIconValue(parsed.toString());
                          setError(null);
                        } else {
                          setError('Icon URL must start with http:// or https://');
                        }
                      } catch {
                        setError('Enter a valid image URL.');
                      }
                    }}
                    className="px-2.5 h-8 rounded-md bg-[var(--rhq-accent)] text-[var(--rhq-accent-text)] text-xs font-semibold cursor-pointer shrink-0"
                  >
                    Apply
                  </button>
                </div>
              )}

              <div className="flex items-center gap-2">
                <span className="text-xs text-[var(--rhq-text-muted)]">Monogram:</span>
                <div className="flex items-center gap-1.5">
                  {MONOGRAM_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      onClick={() => {
                        setIconType('monogram');
                        setIconValue(swatch);
                      }}
                      aria-label={`Use ${swatch} monogram`}
                      className={`w-4 h-4 rounded-full transition-transform cursor-pointer ${
                        iconType === 'monogram' && iconValue === swatch
                          ? 'ring-2 ring-offset-2 ring-offset-[var(--rhq-surface)] ring-white scale-110'
                          : 'opacity-80 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: swatch }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="app-name" className="block text-xs font-medium text-[var(--rhq-text-secondary)] mb-1.5">
                Application name
              </label>
              <input
                id="app-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. YouTube"
                autoFocus
                required
                maxLength={80}
                className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="app-category" className="text-xs font-medium text-[var(--rhq-text-secondary)]">
                  Category
                </label>
                <button
                  type="button"
                  onClick={() => setAddingCategory((prev) => !prev)}
                  className="text-xs text-[var(--rhq-accent)] hover:underline cursor-pointer"
                >
                  {addingCategory ? 'Cancel' : '+ New'}
                </button>
              </div>

              {addingCategory ? (
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    placeholder="Category name"
                    maxLength={40}
                    className="flex-1 min-w-0 h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] focus:outline-none focus:border-[var(--rhq-accent)]"
                  />
                  <button
                    type="button"
                    onClick={handleQuickCreateCategory}
                    className="px-3 h-10 rounded-lg bg-[var(--rhq-accent)] text-[var(--rhq-accent-text)] text-xs font-semibold cursor-pointer shrink-0"
                  >
                    Add
                  </button>
                </div>
              ) : (
                <select
                  id="app-category"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] focus:outline-none focus:border-[var(--rhq-accent)]"
                >
                  <option value="">Uncategorized</option>
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div>
            <label htmlFor="app-url" className="block text-xs font-medium text-[var(--rhq-text-secondary)] mb-1.5">
              Website URL
            </label>
            <input
              id="app-url"
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onBlur={() => {
                if (!isEditing && url.trim() && iconType === 'favicon' && !iconValue.startsWith('data:image/')) {
                  void handleFetchFavicon(url);
                }
              }}
              placeholder="https://example.com"
              required
              className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
            />
          </div>

          <div>
            <label htmlFor="app-desc" className="block text-xs font-medium text-[var(--rhq-text-secondary)] mb-1.5">
              Description (optional)
            </label>
            <input
              id="app-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short note shown on hover"
              maxLength={240}
              className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
            />
          </div>

          <div className="space-y-2.5">
            <label className="flex items-center justify-between py-2 px-3 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] cursor-pointer">
              <span className="flex items-center gap-2 text-sm text-[var(--rhq-text)]">
                <Pin className="w-4 h-4 text-[var(--rhq-accent)]" />
                Pin to top section
              </span>
              <input
                type="checkbox"
                checked={isPinned}
                onChange={(e) => setIsPinned(e.target.checked)}
                className="w-4 h-4 accent-[var(--rhq-accent)]"
              />
            </label>

            {!isHidden && (
              <label className="flex items-center justify-between py-2 px-3 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] cursor-pointer">
                <div>
                  <span className="flex items-center gap-2 text-sm text-[var(--rhq-text)]">
                    <Lock className="w-4 h-4 text-[var(--rhq-accent)]" />
                    Require password to open
                  </span>
                  {isAgencyCategory && (
                    <p className="text-xs text-[var(--rhq-text-muted)] pl-6 mt-0.5">
                      Always required for Agency applications
                    </p>
                  )}
                </div>
                <input
                  type="checkbox"
                  checked={isAgencyCategory || requirePassword}
                  disabled={isAgencyCategory}
                  onChange={(e) => setRequirePassword(e.target.checked)}
                  className="w-4 h-4 accent-[var(--rhq-accent)] disabled:opacity-70"
                />
              </label>
            )}

            <div className="rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3 py-2 space-y-2.5">
              <label className="flex items-center justify-between cursor-pointer">
                <div>
                  <span className="flex items-center gap-2 text-sm text-[var(--rhq-text)]">
                    <EyeOff className="w-4 h-4 text-[var(--rhq-accent)]" />
                    Hide in Vault
                  </span>
                  <p className="text-xs text-[var(--rhq-text-muted)] pl-6 mt-0.5">
                    Completely hidden unless you search your secret keyphrase
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={isHidden}
                  onChange={(e) => setIsHidden(e.target.checked)}
                  className="w-4 h-4 accent-[var(--rhq-accent)]"
                />
              </label>

              {isHidden && !hasVaultKeyphrase && (
                <div className="pt-2 border-t border-[var(--rhq-border)] space-y-1.5">
                  <label
                    htmlFor="inline-vault-keyphrase"
                    className="block text-xs font-medium text-[var(--rhq-text-secondary)]"
                  >
                    Set your secret Vault keyphrase
                  </label>
                  <div className="relative">
                    <input
                      id="inline-vault-keyphrase"
                      type={showInlineKeyphrase ? 'text' : 'password'}
                      value={inlineKeyphrase}
                      onChange={(e) => setInlineKeyphrase(e.target.value)}
                      placeholder="Secret keyphrase (min 4 characters)"
                      autoComplete="off"
                      className="w-full h-9 rounded-md border border-[var(--rhq-border)] bg-[var(--rhq-surface)] px-3 pr-9 text-xs text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowInlineKeyphrase((prev) => !prev)}
                      aria-label={showInlineKeyphrase ? 'Hide keyphrase' : 'Show keyphrase'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] cursor-pointer"
                    >
                      {showInlineKeyphrase ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-[var(--rhq-danger-soft)] px-3.5 py-2.5 text-xs font-medium text-red-400"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-[var(--rhq-border)]">
            {isEditing ? (
              confirmDelete ? (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDelete}
                    disabled={deleting}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
                  >
                    {deleting ? 'Deleting...' : 'Confirm delete'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="px-2.5 py-2 text-xs text-[var(--rhq-text-secondary)] hover:text-[var(--rhq-text)] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium text-red-400 hover:bg-[var(--rhq-danger-soft)] transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete
                </button>
              )
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-[var(--rhq-border)] text-sm font-medium text-[var(--rhq-text-secondary)] hover:text-[var(--rhq-text)] hover:border-[var(--rhq-border-hover)] transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
              >
                {saving ? 'Saving...' : isEditing ? 'Save changes' : 'Add application'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
