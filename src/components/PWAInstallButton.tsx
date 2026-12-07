import { Download, ExternalLink, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export function PWAInstallButton({ compact = false }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, isInIframe, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    if (!showGuide) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setShowGuide(false);
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [showGuide]);

  if (isInstalled) {
    return null;
  }

  async function handleClick() {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) return;
    }
    setShowGuide(true);
  }

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        aria-label="Install Yosi HQ app"
        title="Install Yosi HQ as a standalone app"
        className={`inline-flex items-center gap-1.5 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-surface)] hover:border-[var(--rhq-accent)] text-[var(--rhq-text)] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
          compact ? 'h-9 px-3 text-xs' : 'h-9 px-3.5 text-xs'
        }`}
      >
        <Download className="w-3.5 h-3.5 text-[var(--rhq-accent)]" />
        <span className="hidden sm:inline">Install App</span>
        <span className="sm:hidden">Install</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowGuide(false);
          }}
        >
          <div className="w-full max-w-sm rounded-xl border border-[var(--rhq-border)] bg-[var(--rhq-surface)] p-5 text-[var(--rhq-text)] shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Download className="w-4 h-4 text-[var(--rhq-accent)] shrink-0" />
                <h3 id="pwa-install-title" className="text-sm font-semibold">
                  Install Yosi HQ
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="p-1 rounded-lg text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <p className="text-xs text-[var(--rhq-text-secondary)] leading-relaxed">
                1. Tap the <strong>Share</strong> button in Safari&apos;s toolbar.
                <br />
                2. Scroll down and tap <strong>Add to Home Screen</strong>.
              </p>
            ) : isInIframe ? (
              <div className="space-y-3">
                <p className="text-xs text-[var(--rhq-text-secondary)] leading-relaxed">
                  Chrome does not allow installing apps from inside an embedded preview window.
                </p>
                <p className="text-xs text-[var(--rhq-text-secondary)] leading-relaxed">
                  Open Yosi HQ in its own Chrome tab (or on your deployed Cloudflare Pages URL), then
                  click <strong>Install App</strong> or Chrome&apos;s install icon in the address
                  bar.
                </p>
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setShowGuide(false)}
                  className="w-full h-9 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold transition-colors"
                >
                  <span>Open in New Tab</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            ) : (
              <div className="space-y-2 text-xs text-[var(--rhq-text-secondary)] leading-relaxed">
                <p>To install Yosi HQ onto your computer:</p>
                <p>
                  1. Click the <strong>Install</strong> icon on the right side of Chrome&apos;s
                  address bar.
                </p>
                <p>
                  2. Or open Chrome menu (<strong>⋮</strong>) →{' '}
                  <strong>Cast, save, and share</strong> → <strong>Install page as app...</strong>
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full h-9 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] hover:border-[var(--rhq-border-hover)] text-xs font-medium text-[var(--rhq-text)] cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}
