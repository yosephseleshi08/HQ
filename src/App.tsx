import { ArrowLeft, Plus, Search, Settings, ShieldCheck, X } from 'lucide-react';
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
import { BrandLogo } from './components/BrandLogo';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsModal } from './components/SettingsModal';
import { api, DEFAULT_SETTINGS } from './lib/api';
import type { Category, LauncherApp, LauncherSettings } from './types';

export default function App() {
  const [loadingDashboard, setLoadingDashboard] = useState(true);
  const [apps, setApps] = useState<LauncherApp[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [hasVaultKeyphrase, setHasVaultKeyphrase] = useState(false);
  const [hasLegacyData, setHasLegacyData] = useState(false);
  const [inVault, setInVault] = useState(false);
  const [vaultApps, setVaultApps] = useState<LauncherApp[]>([]);
  const [checkingVaultPhrase, setCheckingVaultPhrase] = useState(false);
  const [settings, setSettings] = useState<LauncherSettings>({ ...DEFAULT_SETTINGS });

  const [searchQuery, setSearchQuery] = useState('');

  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<LauncherApp | null>(null);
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

  const handleExitVault = useCallback(async () => {
    setInVault(false);
    setVaultApps([]);
    setSearchQuery('');
    setEditingApp(null);
    setIsAddModalOpen(false);
    setIsSettingsOpen(false);
    await api.lockVault().catch(() => {});
  }, []);

  // Load main dashboard immediately on mount (no first-wall password screen)
  useEffect(() => {
    let active = true;
    setLoadingDashboard(true);

    api
      .getDashboard()
      .then((data) => {
        if (!active) return;
        setApps(data.apps);
        setCategories(data.categories);
        setSettings(data.settings);
        setHasVaultKeyphrase(Boolean(data.hasVaultKeyphrase));
        setHasLegacyData(Boolean(data.hasLegacyData));
      })
      .catch(() => {
        // Keep default empty state on unexpected IndexedDB error
      })
      .finally(() => {
        if (active) setLoadingDashboard(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const activeApps = inVault ? vaultApps : apps;

  // Background favicon hydration for apps using 'favicon' without cached data URI
  useEffect(() => {
    if (loadingDashboard || activeApps.length === 0) return;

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
          const { iconDataUrl } = await api.fetchFavicon(item.url);
          if (cancelled || !iconDataUrl) continue;
          const { app: updated } = await api.updateApp(item.id, {
            name: item.name,
            url: item.url,
            iconType: 'favicon',
            iconValue: iconDataUrl,
            categoryId: item.categoryId,
            description: item.description,
            isPinned: item.isPinned,
            requirePassword: false,
            isHidden: item.isHidden,
          });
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
  }, [loadingDashboard, activeApps]);

  // Inactivity auto-return timer for Hidden Vault ONLY (main launcher never locks)
  useEffect(() => {
    if (!inVault || settings.autoLockMinutes <= 0) return;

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
        void handleExitVault();
      }
    }, 10_000);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, markActive));
      window.clearInterval(interval);
    };
  }, [inVault, settings.autoLockMinutes, handleExitVault]);

  // Keyboard shortcut: Cmd/Ctrl + K or '/' to focus search
  useEffect(() => {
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
  }, []);

  const categoryNameMap = useMemo(
    () => new Map(categories.map((c) => [c.id, c.name])),
    [categories]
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
    if (!phrase || inVault || checkingVaultPhrase) return;

    setCheckingVaultPhrase(true);
    try {
      const unlocked = await api.unlockVaultByPassword(phrase);
      if (unlocked) {
        setSearchQuery('');
        setVaultApps(unlocked.apps);
        setInVault(true);
        searchInputRef.current?.blur();
      }
    } catch {
      // ignore transient check failure and keep normal search behavior
    } finally {
      setCheckingVaultPhrase(false);
    }
  }

  async function handleTogglePin(app: LauncherApp) {
    const setTarget = inVault ? setVaultApps : setApps;
    setTarget((prev) =>
      prev.map((item) =>
        item.id === app.id ? { ...item, isPinned: !item.isPinned } : item
      )
    );
    try {
      await api.togglePinApp(app.id);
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

    if (!reorderEnabled || !sourceId || sourceId === targetId) return;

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
          requirePassword: false,
        }
      : moved;

    currentOrder.splice(toIndex, 0, updatedMoved);

    const reindexed = currentOrder.map((item, index) => ({ ...item, sortOrder: index }));
    const setTarget = inVault ? setVaultApps : setApps;
    setTarget(reindexed);

    try {
      if (categoryChanged) {
        await api.updateApp(moved.id, {
          name: updatedMoved.name,
          url: updatedMoved.url,
          iconType: updatedMoved.iconType,
          iconValue: updatedMoved.iconValue,
          categoryId: targetCategoryId,
          description: updatedMoved.description,
          isPinned: updatedMoved.isPinned,
          requirePassword: false,
          isHidden: updatedMoved.isHidden,
        });
      }
      await api.reorderApps(
        reindexed.map((item) => item.id),
        inVault ? 'vault' : 'visible'
      );
    } catch {
      if (inVault) {
        const refreshedVault = await api.getVaultApps();
        setVaultApps(refreshedVault.apps);
      } else {
        const refreshed = await api.getDashboard();
        setApps(refreshed.apps);
      }
    }
  }

  function handleDragEnd() {
    setDraggedAppId(null);
    setDropTargetAppId(null);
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
              if (inVault) {
                void handleExitVault();
              }
            }}
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--rhq-accent)] rounded-lg"
          >
            <BrandLogo logoUrl={settings.brandLogo} className="w-7 h-7 shrink-0" />
            <span className="text-base font-semibold tracking-tight">Yosi HQ</span>
          </button>

          {/* Search Zone (also unlocks Hidden Vault when entering the unique password + Enter) */}
          <form onSubmit={handleSearchSubmit} className="flex-1 max-w-md min-w-0">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="w-4 h-4 text-[var(--rhq-text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              />
              <input
                ref={searchInputRef}
                type="search"
                autoComplete="off"
                spellCheck={false}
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
            <PWAInstallButton compact />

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
                  {settings.autoLockMinutes > 0
                    ? `Hidden from your main launcher. Returns to the main page after ${settings.autoLockMinutes} min idle.`
                    : 'Hidden from your main launcher until you exit manually or refresh.'}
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
                  {pinnedApps.map((app) => (
                    <AppTile
                      key={`pin-${app.id}`}
                      app={app}
                      density={settings.gridDensity}
                      requiresPassword={false}
                      reorderEnabled={false}
                      onProtectedOpen={() => {}}
                      onEdit={(selected) => setEditingApp(selected)}
                      onTogglePin={(selected) => void handleTogglePin(selected)}
                      onDragStart={() => {}}
                      onDragOver={() => {}}
                      onDrop={() => {}}
                      onDragEnd={() => {}}
                    />
                  ))}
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
                      {section.items.map((app) => (
                        <AppTile
                          key={app.id}
                          app={app}
                          density={settings.gridDensity}
                          requiresPassword={false}
                          reorderEnabled={reorderEnabled}
                          isDragging={draggedAppId === app.id}
                          isDropTarget={dropTargetAppId === app.id}
                          onProtectedOpen={() => {}}
                          onEdit={(selected) => setEditingApp(selected)}
                          onTogglePin={(selected) => void handleTogglePin(selected)}
                          onDragStart={handleDragStart}
                          onDragOver={handleDragOver}
                          onDrop={(e, id) => void handleDrop(e, id)}
                          onDragEnd={handleDragEnd}
                        />
                      ))}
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
          hasVaultKeyphrase={hasVaultKeyphrase}
          isVaultUnlocked={inVault}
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
              if (inVault) {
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
          onVaultUnlocked={(hiddenApps) => {
            setVaultApps(hiddenApps);
          }}
        />
      )}

      {/* Essential Settings Modal */}
      {isSettingsOpen && (
        <SettingsModal
          hasVaultKeyphrase={hasVaultKeyphrase}
          hasLegacyData={hasLegacyData}
          settings={settings}
          categories={categories}
          apps={activeApps}
          onClose={() => setIsSettingsOpen(false)}
          onSettingsUpdated={(updated) => setSettings(updated)}
          onCategoriesUpdated={(nextCategories, nextVisibleApps, nextVaultApps) => {
            setCategories(nextCategories);
            if (nextVisibleApps) {
              setApps(nextVisibleApps);
            }
            if (nextVaultApps) {
              setVaultApps(nextVaultApps);
            }
          }}
          onRestored={(restoredApps, restoredCats, restoredSettings, nextHasVault, nextHasLegacy) => {
            setApps(restoredApps);
            setCategories(restoredCats);
            setSettings(restoredSettings);
            if (typeof nextHasVault === 'boolean') {
              setHasVaultKeyphrase(nextHasVault);
            }
            if (typeof nextHasLegacy === 'boolean') {
              setHasLegacyData(nextHasLegacy);
            }
            if (inVault) {
              void api
                .getVaultApps()
                .then((res) => setVaultApps(res.apps))
                .catch(() => {});
            }
          }}
          onVaultKeyphraseConfigured={() => {
            setHasVaultKeyphrase(true);
            if (!inVault) {
              void api.lockVault().catch(() => {});
            }
          }}
        />
      )}
      <OfflineIndicator />
    </div>
  );
}
