import { signInWithPopup, signOut, type User } from 'firebase/auth';
import { Eye, EyeOff, KeyRound, Lock, LogOut } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../lib/api';
import { auth, googleProvider } from '../lib/firebase';
import type { LauncherSettings } from '../types';

interface LockScreenProps {
  user: User | null;
  initialized: boolean;
  brandLogo?: string;
  lockReason?: string | null;
  onUnlock: (settings: LauncherSettings) => void;
}

export function RidgeMark({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="8"
        fill="var(--rhq-surface-elevated)"
        stroke="var(--rhq-border-hover)"
        strokeWidth="1.25"
      />
      <path
        d="M7 22L13.5 11.5L18 18.5L21 14L25 22H7Z"
        stroke="var(--rhq-accent)"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function BrandLogo({
  logoUrl,
  className = 'w-8 h-8',
}: {
  logoUrl?: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [logoUrl]);

  const trimmed = (logoUrl || '').trim();
  const isRenderable =
    !failed &&
    (trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('data:image/'));

  if (isRenderable) {
    return (
      <img
        src={trimmed}
        alt="Yosi HQ"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${className} rounded-lg object-cover border border-[var(--rhq-border-hover)] shrink-0`}
        draggable={false}
      />
    );
  }

  return <RidgeMark className={className} />;
}

export function LockScreen({
  user,
  initialized,
  brandLogo,
  lockReason,
  onUnlock,
}: LockScreenProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(lockReason || null);

  useEffect(() => {
    setError(lockReason || null);
  }, [lockReason]);

  async function handleGoogleSignIn() {
    setError(null);
    setSigningIn(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError('Sign-in was cancelled. Click below to try again.');
      } else {
        setError('Unable to sign in with Google. Please try again.');
      }
    } finally {
      setSigningIn(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!user) return;
    setError(null);

    if (!initialized) {
      if (password.length < 8) {
        setError('Master password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    } else if (!password) {
      setError('Enter your master password.');
      return;
    }

    setSubmitting(true);
    try {
      const result = initialized
        ? await api.login(user.uid, password)
        : await api.setupMasterPassword(user.uid, password);
      setPassword('');
      setConfirmPassword('');
      onUnlock(result.settings);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to verify password with database. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="min-h-screen flex flex-col items-center justify-center px-6 py-12 bg-[var(--rhq-bg)] text-[var(--rhq-text)]">
      <div className="w-full max-w-[420px]">
        <div className="flex items-center gap-3 mb-8">
          <BrandLogo logoUrl={brandLogo} className="w-9 h-9 shrink-0" />
          <span className="text-xl font-semibold tracking-tight">Yosi HQ</span>
        </div>

        <section
          aria-labelledby="lock-heading"
          className="rounded-xl border border-[var(--rhq-border)] bg-[var(--rhq-surface)] p-7"
        >
          {!user ? (
            <div className="space-y-5">
              <div>
                <div className="flex items-center gap-2.5 mb-2">
                  <Lock className="w-4 h-4 text-[var(--rhq-accent)] shrink-0" />
                  <h1 id="lock-heading" className="text-lg font-semibold tracking-tight">
                    Sign in to Yosi HQ
                  </h1>
                </div>
                <p className="text-sm text-[var(--rhq-text-secondary)] leading-relaxed">
                  Connect your Google account so your master password, saved applications, and Hidden
                  Vault stay synced across restarts and devices.
                </p>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-500/30 bg-[var(--rhq-danger-soft)] px-3.5 py-2.5 text-xs font-medium text-red-400"
                >
                  {error}
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                disabled={signingIn}
                className="w-full h-11 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer flex items-center justify-center gap-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rhq-accent)]"
              >
                {signingIn ? 'Signing in...' : 'Continue with Google'}
              </button>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 pb-4 mb-5 border-b border-[var(--rhq-border)]">
                <span className="text-xs text-[var(--rhq-text-secondary)] truncate">
                  {user.email || 'Signed in'}
                </span>
                <button
                  type="button"
                  onClick={() => void signOut(auth)}
                  className="inline-flex items-center gap-1 text-xs text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] shrink-0 cursor-pointer"
                >
                  <LogOut className="w-3 h-3" />
                  Switch account
                </button>
              </div>

              <div className="flex items-center gap-2.5 mb-2">
                {initialized ? (
                  <Lock className="w-4 h-4 text-[var(--rhq-accent)] shrink-0" />
                ) : (
                  <KeyRound className="w-4 h-4 text-[var(--rhq-accent)] shrink-0" />
                )}
                <h1 id="lock-heading" className="text-lg font-semibold tracking-tight">
                  {initialized ? 'Enter master password' : 'Set your master password'}
                </h1>
              </div>

              <p className="text-sm text-[var(--rhq-text-secondary)] leading-relaxed mb-6">
                {initialized
                  ? 'Your saved applications stay locked until you verify your master password.'
                  : 'First-time setup. Choose a master password to protect access to your private launcher.'}
              </p>

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="master-password"
                    className="block text-xs font-medium text-[var(--rhq-text-secondary)] mb-1.5"
                  >
                    {initialized ? 'Master password' : 'Create master password'}
                  </label>
                  <div className="relative">
                    <input
                      id="master-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoFocus
                      autoComplete={initialized ? 'current-password' : 'new-password'}
                      placeholder={initialized ? 'Enter password' : 'Minimum 8 characters'}
                      className="w-full h-11 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3.5 pr-10 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)] transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] transition-colors rounded-md focus-visible:outline-2 focus-visible:outline-[var(--rhq-accent)]"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {!initialized && (
                  <div>
                    <label
                      htmlFor="confirm-master-password"
                      className="block text-xs font-medium text-[var(--rhq-text-secondary)] mb-1.5"
                    >
                      Confirm master password
                    </label>
                    <input
                      id="confirm-master-password"
                      type={showPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="Re-enter password"
                      className="w-full h-11 rounded-lg border border-[var(--rhq-border)] bg-[var(--rhq-bg)] px-3.5 text-sm text-[var(--rhq-text)] placeholder:text-[var(--rhq-text-muted)] focus:outline-none focus:border-[var(--rhq-accent)] transition-colors"
                    />
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-500/30 bg-[var(--rhq-danger-soft)] px-3.5 py-2.5 text-xs font-medium text-red-400"
                  >
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full h-11 rounded-lg bg-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-hover)] text-[var(--rhq-accent-text)] text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rhq-accent)]"
                >
                  {submitting
                    ? initialized
                      ? 'Unlocking...'
                      : 'Saving...'
                    : initialized
                      ? 'Unlock Yosi HQ'
                      : 'Save & Open Launcher'}
                </button>
              </form>
            </>
          )}
        </section>

        <p className="mt-5 text-xs text-[var(--rhq-text-muted)] leading-relaxed">
          Password protection keeps your saved applications private from local browser access. It
          does not anonymize or hide your network activity.
        </p>
      </div>
    </main>
  );
}
