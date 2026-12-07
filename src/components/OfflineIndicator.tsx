import { useOnlineStatus } from '../hooks/useOnlineStatus';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-[var(--rhq-surface)] px-3 py-1.5 text-xs font-medium text-amber-400 shadow-lg"
    >
      <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
      Offline Mode — Local vault active
    </div>
  );
}
