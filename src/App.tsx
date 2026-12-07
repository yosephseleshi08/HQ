import { ArrowLeft, Lock, Plus, Search, Settings, ShieldCheck, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
} from 'react';
import { AppModal } from './components/AppModal';
import { AppTile } from './components/AppTile';
import { BrandLogo, LockScreen } from './components/LockScreen';
import { PasswordVerifyModal } from './components/PasswordVerifyModal';
import { SettingsModal } from './components/SettingsModal';
import { VaultGateModal } from './components/VaultGateModal';
import { api, ApiError } from './lib/api';
import type { Category, LauncherApp, LauncherSettings } from './types';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [initialized, setInitialized] = useState(true);
  const [envManaged, setEnvManaged] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [lockReason, setLockReason] = useState<string | null>(null);

  const [apps, setApps] = useState<LauncherApp[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [hasVaultKeyphrase, setHasVaultKeyphrase] = useState(false);
  const [vaultToken, setVaultToken] = useState<string | null>(null);
  const [vaultApps, setVaultApps] = useState<LauncherApp[]>([]);
  const [pendingVaultPhrase, setPendingVaultPhrase] = useState<string | null>(null);
  const [checkingVaultPhrase, setCheckingVaultPhrase] = useState(false);
  const [settings, setSettings] = useState<LauncherSettings>({
    autoLockMinutes: 15,
    appearance: 'obsidian',
    gridDensity: 'comfortable',
    brandLogo: 'https://i.ibb.co/8Dp46NRW/asset-17964221518582sebzodpu.jpg',
  });
  const [loadingDashboard, setLoadingDashboard] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<LauncherApp | null>(null);
  const [verifyingApp, setVerifyingApp] = useState<{
    app: LauncherApp;
    purpose: 'open' | 'edit';
  } | null>(null);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const [draggedAppId, setDraggedAppId] = useState<string | null>(null);
  const [dropTargetAppId, setDropTargetAppId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const lastActivityRef = useRef<number>(Date.now());
  const attemptedFaviconsRef = useRef<Set<string>>(new Set());

  // Apply appearance theme to document root
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.appearance);
    if (settings.appearance === 'daylight') {
      root.classList.remove('dark');
    } else {
      root.classList.add('dark');
    }
  }, [settings.appearance]);

  // Initial auth status check
  useEffect(() => {
    let active = true;
    api
      .getAuthStatus(null)
      .then((status) => {
        if (!active) return;
        setInitialized(status.initialized);
        setEnvManaged(status.envManaged);
        if (typeof status.brandLogo === 'string') {
          setSettings((prev) => ({ ...prev, brandLogo: status.brandLogo || '' }));
        }
      })
      .catch(() => {
        // fallback stays on lock screen
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLock = useCallback(
    async (reason?: string) => {
      const currentToken = token;
      setToken(null);
      setVaultToken(null);
      setVaultApps([]);
      setPendingVaultPhrase(null);
      setHasVaultKeyphrase(false);
      setApps([]);
      setCategories([]);
      setIsAddModalOpen(false);
      setEditingApp(null);
      setVerifyingApp(null);
      setIsSettingsOpen(false);
      setSearchQuery('');
      setLockReason(reason || null);

      if (currentToken) {
        try {
          await api.logout(currentToken);
        } catch {
          // ignore logout errors
        }
      }
    },
    [token]
  );

  const handleExitVault = useCallback(async () => {
    const currentToken = token;
    const currentVaultToken = vaultToken;
    setVaultToken(null);
    setVaultApps([]);
    setSearchQuery('');
    setEditingApp(null);
    setIsAddModalOpen(false);
    setVerifyingApp(null);
    if (currentToken && currentVaultToken) {
      try {
        await api.lockVault(currentToken, currentVaultToken);
      } catch {
        // ignore lock errors
      }
    }
  }, [token, vaultToken]);

  // Load dashboard when unlocked
  useEffect(() => {
    if (!token) return;
    let active = true;
    setLoadingDashboard(true);

    api
      .getDashboard(token)
      .then((data) => {
        if (!active) return;
        setApps(data.apps);
        setCategories(data.categories);
        setSettings(data.settings);
        setHasVaultKeyphrase(Boolean(data.hasVaultKeyphrase));
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          void handleLock('Your session expired. Enter your master password to continue.');
        }
      })
      .finally(() => {
        if (active) setLoadingDashboard(false);
      });

    return () => {
      active = false;
    };
  }, [token, handleLock]);

  const inVault = Boolean(vaultToken);
  const activeApps = inVault ? vaultApps : apps;

  // Background favicon hydration for apps using 'favicon' without cached data URI
  useEffect(() => {
    if (!token || activeApps.length === 0) return;

    const pending = activeApps.filter(
      (app) =>
        app.iconType === 'favicon' &&
        !app.iconValue.startsWith('data:image/') &&
        !attemptedFaviconsRef.current.has(app.id)
    );

    if (pending.length === 0) return;

    let cancelled = false;
    (async () => {
      for (const item of pending) {
        if (cancelled) break;
        attemptedFaviconsRef.current.add(item.id);
        try {
          const { iconDataUrl } = await api.fetchFavicon(token, item.url);
          if (cancelled || !iconDataUrl) continue;
          const { app: updated } = await api.updateApp(
            token,
            item.id,
            {
              name: item.name,
              url: item.url,
              iconType: 'favicon',
              iconValue: iconDataUrl,
              categoryId: item.categoryId,
              description: item.description,
              isPinned: item.isPinned,
              requirePassword: item.requirePassword,
              isHidden: item.isHidden,
            },
            item.isHidden ? vaultToken : null
          );
          if (!cancelled) {
            if (updated.isHidden) {
              setVaultApps((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
            } else {
              setApps((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
            }
          }
        } catch {
          // keep clean monogram fallback
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [token, vaultToken, activeApps]);

  // Inactivity auto-lock monitor
  useEffect(() => {
    if (!token || settings.autoLockMinutes <= 0) return;

    const markActive = () => {
      lastActivityRef.current = Date.now();
    };

    const events: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'scroll',
    ];
    events.forEach((evt) => window.addEventListener(evt, markActive, { passive: true }));
    lastActivityRef.current = Date.now();

    const interval = window.setInterval(() => {
      const idleMs = Date.now() - lastActivityRef.current;
      if (idleMs >= settings.autoLockMinutes * 60 * 1000) {
        void handleLock(
          `Locked automatically after ${settings.autoLockMinutes} minutes of inactivity.`
        );
      }
    }, 10_000);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, markActive));
      window.clearInterval(interval);
    };
  }, [token, settings.autoLockMinutes, handleLock]);

  // Keyboard shortcut: Cmd/Ctrl + K or '/' to focus search
  useEffect(() => {
    if (!token) return;

    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (!isInput && e.key === '/') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [token]);

  const categoryNameMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories]
  );

  const isAppPasswordProtected = useCallback(
    (app: LauncherApp) => {
      if (inVault) return false;
      if (app.requirePassword) return true;
      if (!app.categoryId) return false;
      const catName = categoryNameMap.get(app.categoryId);
      return Boolean(catName && catName.trim().toLowerCase() === 'agency');
    },
    [inVault, categoryNameMap]
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredApps = useMemo(() => {
    return activeApps.filter((app) => {
      if (!normalizedQuery) return true;

      const catName = app.categoryId ? categoryNameMap.get(app.categoryId) || '' : '';
      return (
        app.name.toLowerCase().includes(normalizedQuery) ||
        app.url.toLowerCase().includes(normalizedQuery) ||
        app.description.toLowerCase().includes(normalizedQuery) ||
        catName.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [activeApps, normalizedQuery, categoryNameMap]);

  const categorySections = useMemo(() => {
    const sections: Array<{ id: string; title: string; items: LauncherApp[] }> = [];
    const knownCategoryIds = new Set(categories.map((c) => c.id));

    for (const cat of categories) {
      const items = filteredApps.filter((app) => app.categoryId === cat.id);
      if (items.length > 0) {
        sections.push({ id: cat.id, title: cat.name, items });
      }
    }

    const uncategorized = filteredApps.filter(
      (app) => !app.categoryId || !knownCategoryIds.has(app.categoryId)
    );
    if (uncategorized.length > 0) {
      sections.push({ id: 'uncategorized', title: 'Other Applications', items: uncategorized });
    }

    return sections;
  }, [categories, filteredApps]);

  const pinnedApps = useMemo(
    () => activeApps.filter((app) => app.isPinned),
    [activeApps]
  );

  const showPinnedRow = !normalizedQuery && pinnedApps.length > 0;

  const reorderEnabled = !normalizedQuery;

  async function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    const phrase = searchQuery.trim();
    if (!token || !phrase || inVault || checkingVaultPhrase) return;

    setCheckingVaultPhrase(true);
    try {
      const { matched } = await api.checkVaultKeyphrase(token, phrase);
      if (matched) {
        setSearchQuery('');
        setPendingVaultPhrase(phrase);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        void handleLock('Your session expired. Enter your master password to continue.');
      }
    } finally {
      setCheckingVaultPhrase(false);
    }
  }

  async function handleTogglePin(app: LauncherApp) {
    if (!token) return;
    const setTarget = inVault ? setVaultApps : setApps;
    setTarget((prev) =>
      prev.map((item) =>
        item.id === app.id ? { ...item, isPinned: !item.isPinned } : item
      )
    );
    try {
      await api.togglePinApp(token, app.id, inVault ? vaultToken : null);
    } catch {
      // revert on failure
      setTarget((prev) =>
        prev.map((item) =>
          item.id === app.id ? { ...item, isPinned: app.isPinned } : item
        )
      );
    }
  }

  function handleDragStart(e: DragEvent<HTMLElement>, appId: string) {
    if (!reorderEnabled) return;
    setDraggedAppId(appId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', appId);
  }

  function handleDragOver(e: DragEvent<HTMLElement>, appId: string) {
    if (!reorderEnabled || !draggedAppId || draggedAppId === appId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropTargetAppId(appId);
  }

  async function handleDrop(e: DragEvent<HTMLElement>, targetId: string) {
    e.preventDefault();
    const sourceId = draggedAppId || e.dataTransfer.getData('text/plain');
    setDraggedAppId(null);
    setDropTargetAppId(null);

    if (!reorderEnabled || !token || !sourceId || sourceId === targetId) return;

    const currentOrder = [...activeApps];
    const fromIndex = currentOrder.findIndex((a) => a.id === sourceId);
    const toIndex = currentOrder.findIndex((a) => a.id === targetId);
    if (fromIndex === -1 || toIndex === -1) return;

    const targetCategoryId = currentOrder[toIndex].categoryId;
    const [moved] = currentOrder.splice(fromIndex, 1);
    const categoryChanged = moved.categoryId !== targetCategoryId;

    const updatedMoved: LauncherApp = categoryChanged
      ? {
          ...moved,
          categoryId: targetCategoryId,
          requirePassword:
            moved.requirePassword ||
            Boolean(
              targetCategoryId &&
                categoryNameMap.get(targetCategoryId)?.trim().toLowerCase() === 'agency'
            ),
        }
      : moved;

    currentOrder.splice(toIndex, 0, updatedMoved);

    const reindexed = currentOrder.map((item, index) => ({ ...item, sortOrder: index }));
    const setTarget = inVault ? setVaultApps : setApps;
    setTarget(reindexed);

    try {
      if (categoryChanged) {
        await api.updateApp(
          token,
          updatedMoved.id,
          {
            name: updatedMoved.name,
            url: updatedMoved.url,
            iconType: updatedMoved.iconType,
            iconValue: updatedMoved.iconValue,
            categoryId: targetCategoryId,
            description: updatedMoved.description,
            isPinned: updatedMoved.isPinned,
            requirePassword: updatedMoved.requirePassword,
            isHidden: updatedMoved.isHidden,
          },
          inVault ? vaultToken : null
        );
      }
      await api.reorderApps(
        token,
        reindexed.map((a) => a.id),
        inVault ? 'vault' : 'visible',
        inVault ? vaultToken : null
      );
    } catch {
      if (inVault && vaultToken) {
        const refreshedVault = await api.getVaultApps(token, vaultToken);
        setVaultApps(refreshedVault.apps);
      } else {
        const refreshed = await api.getDashboard(token);
        setApps(refreshed.apps);
      }
    }
  }

  function handleDragEnd() {
    setDraggedAppId(null);
    setDropTargetAppId(null);
  }

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--rhq-bg)] text-[var(--rhq-text-muted)] text-sm">
        Loading Yosi HQ...
      </div>
    );
  }

  if (!token) {
    return (
      <LockScreen
        initialized={initialized}
        brandLogo={settings.brandLogo}
        lockReason={lockReason}
        onUnlock={(newToken, loadedSettings) => {
          setInitialized(true);
          setLockReason(null);
          setSettings(loadedSettings);
          setToken(newToken);
        }}
      />
    );
  }

  const gridClass =
    settings.gridDensity === 'compact'
      ? 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7 gap-3'
      : 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4';

  return (
    <div className="min-h-screen bg-[var(--rhq-bg)] text-[var(--rhq-text)] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-[var(--rhq-border)] bg-[var(--rhq-bg)]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          {/* Brand Zone: single clean wordmark */}
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
            }}
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--rhq-accent)] rounded-lg"
          >
            <BrandLogo logoUrl={settings.brandLogo} className="w-7 h-7 shrink-0" />
            <span className="text-base font-semibold tracking-tight">Yosi HQ</span>
          </button>

          {/* Search Zone */}
          <form onSubmit={handleSearchSubmit} className="flex-1 max-w-md min-w-0">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="w-4 h-4 text-[var(--rhq-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                ref={searchInputRef}
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('');
                    searchInputRef.current?.blur();
                  }
                }}
                placeholder={inVault ? 'Search Hidden Vault...' : 'Search applications...'}
                aria-label="Search applications"
                className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-surface)] pl-10 pr-20 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)] transition-colors"
              />
              <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1">
                {searchQuery ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="p-1 rounded text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="submit"
                      disabled={checkingVaultPhrase}
                      aria-label="Submit search"
                      title="Search"
                      className="inline-flex items-center justify-center w-7 h-7 rounded-md bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] transition-colors disabled:opacity-60 cursor-pointer"
                    >
                      <Search className="w-3.5 h-3.5" />
                    </button>
                  </>
                ) : (
                  <kbd
                    aria-hidden="true"
                    className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded border border-[var(--rhq-border)] text-[11px] font-mono-tabular text-[var(--rhq-text-muted)] pointer-events-none"
                  >
                    /
                  </kbd>
                )}
              </div>
            </div>
          </form>

          {/* Primary Actions */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsAddModalOpen(true)}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rhq-accent)]"
            >
              <Plus className="w-4 h-4" />
              <span className="hidden sm:inline">Add Application</span>
              <span className="sm:hidden">Add</span>
            </button>

            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              aria-label="Settings"
              title="Settings"
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-surface)] hover:border-[var(--rhq-border-hover)] text-[var(--rhq-text-secondary)] hover:text-[var(--rhq-text)] transition-colors shrink-0 cursor-pointer"
            >
              <Settings className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void handleLock()}
              aria-label="Lock Yosi HQ"
              title="Lock"
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-surface)] hover:border-[var(--rhq-border-hover)] text-xs font-medium text-[var(--rhq-text-secondary)] hover:text-[var(--rhq-text)] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Lock className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Lock</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Launcher Workspace */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-9">
        {inVault && (
          <div className="rounded-xl border border-[var(--rhq-accent)]/40 bg-[var(--rhq-surface)] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-[var(--rhq-accent-soft)] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4 text-[var(--rhq-accent)]" />
              </div>
              <div>
                <h1 className="text-sm font-semibold text-[var(--rhq-text)]">
                  Hidden Vault · <span className="font-mono-tabular">{vaultApps.length}</span>
                </h1>
                <p className="text-xs text-[var(--rhq-text-secondary)] mt-0.5">
                  These applications stay completely hidden from your main launcher and search results.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsAddModalOpen(true)}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Hidden App
              </button>
              <button
                type="button"
                onClick={() => void handleExitVault()}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium text-[var(--rhq-text)] transition-colors cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Exit Vault
              </button>
            </div>
          </div>
        )}

        {loadingDashboard ? (
          <div className={gridClass}>
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-36 rounded-xl border border-[var(--rhq-border)] bg-[var(--rhq-surface)] animate-pulse"
              />
            ))}
          </div>
        ) : (
          <>
            {/* Pinned Section */}
            {showPinnedRow && (
              <section aria-labelledby="pinned-heading" className="space-y-3.5">
                <div className="flex items-center justify-between">
                  <h2
                    id="pinned-heading"
                    className="text-xs font-semibold text-[var(--rhq-text-secondary)] tracking-wide"
                  >
                    Pinned · <span className="font-mono-tabular">{pinnedApps.length}</span>
                  </h2>
                  {reorderEnabled && activeApps.length > 1 && (
                    <span className="hidden sm:inline text-xs text-[var(--rhq-text-muted)]">
                      Drag cards to reorder
                    </span>
                  )}
                </div>
                <div className={gridClass}>
                  {pinnedApps.map((app) => {
                    const requiresPwd = isAppPasswordProtected(app);
                    return (
                      <AppTile
                        key={`pin-${app.id}`}
                        app={app}
                        density={settings.gridDensity}
                        requiresPassword={requiresPwd}
                        reorderEnabled={false}
                        onProtectedOpen={(selected) =>
                          setVerifyingApp({ app: selected, purpose: 'open' })
                        }
                        onEdit={(selected) => {
                          if (requiresPwd) {
                            setVerifyingApp({ app: selected, purpose: 'edit' });
                          } else {
                            setEditingApp(selected);
                          }
                        }}
                        onTogglePin={(selected) => void handleTogglePin(selected)}
                        onDragStart={() => {}}
                        onDragOver={() => {}}
                        onDrop={() => {}}
                        onDragEnd={() => {}}
                      />
                    );
                  })}
                </div>
              </section>
            )}

            {/* All Applications Divided by Category */}
            {filteredApps.length === 0 ? (
              <div className="rounded-xl border border-[var(--rhq-border)] bg-[var(--rhq-surface)] py-14 px-6 text-center space-y-3">
                <p className="text-sm font-medium text-[var(--rhq-text)]">
                  {normalizedQuery
                    ? `No applications matching "${searchQuery.trim()}"`
                    : inVault
                      ? 'Your Hidden Vault is empty'
                      : 'No applications saved yet'}
                </p>
                <p className="text-xs text-[var(--rhq-text-muted)]">
                  {normalizedQuery
                    ? 'Try another search term or clear the search box.'
                    : inVault
                      ? 'Add an application here or mark any existing application as "Hide in Vault".'
                      : 'Add any website, agency portal, or web tool to launch it in a new tab.'}
                </p>
                <div className="pt-2">
                  {normalizedQuery ? (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="px-4 py-2 rounded-lg border border-[var(--rhq-border)] text-xs font-medium hover:border-[var(--rhq-border-hover)] cursor-pointer"
                    >
                      Clear search
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setIsAddModalOpen(true)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Application
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-8">
                {categorySections.map((section, idx) => (
                  <section
                    key={section.id}
                    aria-labelledby={`cat-heading-${section.id}`}
                    className={`space-y-3.5 ${
                      showPinnedRow || idx > 0
                        ? 'pt-7 border-t border-[var(--rhq-border)]'
                        : ''
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <h2
                        id={`cat-heading-${section.id}`}
                        className="text-xs font-semibold text-[var(--rhq-text-secondary)] tracking-wide"
                      >
                        {section.title} ·{' '}
                        <span className="font-mono-tabular">{section.items.length}</span>
                      </h2>
                      {!showPinnedRow && idx === 0 && reorderEnabled && activeApps.length > 1 && (
                        <span className="hidden sm:inline text-xs text-[var(--rhq-text-muted)]">
                          Drag cards to reorder
                        </span>
                      )}
                    </div>

                    <div className={gridClass}>
                      {section.items.map((app) => {
                        const requiresPwd = isAppPasswordProtected(app);
                        return (
                          <AppTile
                            key={app.id}
                            app={app}
                            density={settings.gridDensity}
                            requiresPassword={requiresPwd}
                            reorderEnabled={reorderEnabled}
                            isDragging={draggedAppId === app.id}
                            isDropTarget={dropTargetAppId === app.id}
                            onProtectedOpen={(selected) =>
                              setVerifyingApp({ app: selected, purpose: 'open' })
                            }
                            onEdit={(selected) => {
                              if (requiresPwd) {
                                setVerifyingApp({ app: selected, purpose: 'edit' });
                              } else {
                                setEditingApp(selected);
                              }
                            }}
                            onTogglePin={(selected) => void handleTogglePin(selected)}
                            onDragStart={handleDragStart}
                            onDragOver={handleDragOver}
                            onDrop={(e, id) => void handleDrop(e, id)}
                            onDragEnd={handleDragEnd}
                          />
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </main>

      {/* Add / Edit Application Modal */}
      {(isAddModalOpen || editingApp) && (
        <AppModal
          token={token}
          vaultToken={vaultToken}
          hasVaultKeyphrase={hasVaultKeyphrase}
          defaultHidden={inVault}
          app={editingApp}
          categories={categories}
          defaultCategoryId={null}
          onClose={() => {
            setIsAddModalOpen(false);
            setEditingApp(null);
          }}
          onSaved={(savedApp) => {
            if (savedApp.isHidden) {
              setApps((prev) => prev.filter((item) => item.id !== savedApp.id));
              if (vaultToken) {
                setVaultApps((prev) => {
                  const exists = prev.some((item) => item.id === savedApp.id);
                  return exists
                    ? prev.map((item) => (item.id === savedApp.id ? savedApp : item))
                    : [...prev, savedApp];
                });
              }
            } else {
              setVaultApps((prev) => prev.filter((item) => item.id !== savedApp.id));
              setApps((prev) => {
                const exists = prev.some((item) => item.id === savedApp.id);
                return exists
                  ? prev.map((item) => (item.id === savedApp.id ? savedApp : item))
                  : [...prev, savedApp];
              });
            }
          }}
          onDeleted={(deletedId) => {
            setApps((prev) => prev.filter((item) => item.id !== deletedId));
            setVaultApps((prev) => prev.filter((item) => item.id !== deletedId));
          }}
          onCategoryCreated={(newCat) => {
            setCategories((prev) => [...prev, newCat]);
          }}
          onVaultKeyphraseConfigured={() => setHasVaultKeyphrase(true)}
        />
      )}

      {/* Hidden Vault Password Verification Gate */}
      {pendingVaultPhrase && (
        <VaultGateModal
          token={token}
          phrase={pendingVaultPhrase}
          onClose={() => setPendingVaultPhrase(null)}
          onUnlocked={(newVaultToken, hiddenApps) => {
            setPendingVaultPhrase(null);
            setVaultToken(newVaultToken);
            setVaultApps(hiddenApps);
            setSearchQuery('');
          }}
        />
      )}

      {/* Password Gate Modal for Agency / Protected Apps */}
      {verifyingApp && (
        <PasswordVerifyModal
          token={token}
          app={verifyingApp.app}
          purpose={verifyingApp.purpose}
          onClose={() => setVerifyingApp(null)}
          onVerifiedEdit={(appToEdit) => setEditingApp(appToEdit)}
        />
      )}

      {/* Essential Settings Modal */}
      {isSettingsOpen && (
        <SettingsModal
          token={token}
          vaultToken={vaultToken}
          envManaged={envManaged}
          hasVaultKeyphrase={hasVaultKeyphrase}
          settings={settings}
          categories={categories}
          apps={activeApps}
          onClose={() => setIsSettingsOpen(false)}
          onSettingsUpdated={(updated) => setSettings(updated)}
          onCategoriesUpdated={(nextCategories, nextApps) => {
            setCategories(nextCategories);
            if (nextApps) {
              setApps(nextApps.filter((a) => !a.isHidden));
              if (vaultToken) {
                setVaultApps(nextApps.filter((a) => a.isHidden));
              }
            }
          }}
          onRestored={(restoredApps, restoredCats, restoredSettings) => {
            setApps(restoredApps);
            setCategories(restoredCats);
            setSettings(restoredSettings);
            if (vaultToken) {
              void api
                .getVaultApps(token, vaultToken)
                .then((res) => setVaultApps(res.apps))
                .catch(() => {});
            }
          }}
          onVaultKeyphraseConfigured={() => setHasVaultKeyphrase(true)}
        />
      )}
    </div>
  );
}
