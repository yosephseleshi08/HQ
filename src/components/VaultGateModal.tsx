import { Eye, EyeOff, ShieldCheck, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import type { LauncherApp } from '../types';

interface VaultGateModalProps {
  token: string;
  phrase: string;
  onClose: () => void;
  onUnlocked: (vaultToken: string, hiddenApps: LauncherApp[]) => void;
}

export function VaultGateModal({
  token,
  phrase,
  onClose,
  onUnlocked,
}: VaultGateModalProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!password) {
      setError('Enter your master password.');
      return;
    }

    setError(null);
    setUnlocking(true);
    try {
      const result = await api.unlockVault(token, phrase, password);
      setPassword('');
      onUnlocked(result.vaultToken, result.apps);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to unlock Hidden Vault.');
    } finally {
      setUnlocking(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vault-gate-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-sm rounded-xl border border-[var(--rhq-border)] bg-[var(--rhq-surface)] text-[var(--rhq-text)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--rhq-border)]">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-4 h-4 text-[var(--rhq-accent)] shrink-0" />
            <h2 id="vault-gate-title" className="text-sm font-semibold truncate">
              Hidden Vault
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cancel vault unlock"
            className="p-1 rounded-lg text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] hover:bg-[var(--rhq-surface-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <p className="text-xs text-[var(--rhq-text-secondary)] leading-relaxed">
            Keyphrase recognized. Enter your master password to open your Hidden Vault.
          </p>

          <div className="relative">
            <input
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
              autoComplete="current-password"
              placeholder="Enter master password"
              className="w-full h-10 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3.5 pr-10 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] cursor-pointer"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-[var(--rhq-danger-soft)] px-3 py-2 text-xs font-medium text-red-400"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-[var(--rhq-border)] text-xs font-medium text-[var(--rhq-text-secondary)] hover:text-[var(--rhq-text)] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={unlocking}
              className="px-4 py-2 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-xs font-semibold transition-colors disabled:opacity-60 cursor-pointer"
            >
              {unlocking ? 'Verifying...' : 'Open Vault'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
