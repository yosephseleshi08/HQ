import { GripVertical, Lock, Pencil, Pin } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import type { GridDensity, LauncherApp } from '../types';
import { AppIcon } from './AppIcon';

interface AppTileProps {
  app: LauncherApp;
  density: GridDensity;
  requiresPassword: boolean;
  isDragging?: boolean;
  isDropTarget?: boolean;
  reorderEnabled: boolean;
  onProtectedOpen: (app: LauncherApp) => void;
  onEdit: (app: LauncherApp) => void;
  onTogglePin: (app: LauncherApp) => void;
  onDragStart: (e: DragEvent<HTMLElement>, appId: string) => void;
  onDragOver: (e: DragEvent<HTMLElement>, appId: string) => void;
  onDrop: (e: DragEvent<HTMLElement>, appId: string) => void;
  onDragEnd: () => void;
}

export function getSafeExternalHref(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return '#';
  } catch {
    return '#';
  }
}

export function AppTile({
  app,
  density,
  requiresPassword,
  isDragging = false,
  isDropTarget = false,
  reorderEnabled,
  onProtectedOpen,
  onEdit,
  onTogglePin,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: AppTileProps) {
  const [hovered, setHovered] = useState(false);
  const safeHref = getSafeExternalHref(app.url);
  const isCompact = density === 'compact';

  const containerClassName = `group relative rounded-xl border transition-all duration-150 ease-out select-none w-full ${
    isDropTarget
      ? 'border-[var(--rhq-accent)] bg-[var(--rhq-accent-soft)]'
      : 'border-[var(--rhq-border)] bg-[var(--rhq-surface)] hover:border-[var(--rhq-border-hover)] hover:bg-[var(--rhq-surface-hover)]'
  } ${isDragging ? 'opacity-45 scale-[0.98]' : 'opacity-100 hover:-translate-y-0.5'}`;

  const triggerClassName = `flex flex-col items-center justify-center w-full rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--rhq-accent)] ${
    isCompact ? 'px-3 py-4 gap-2.5' : 'px-4 py-6 gap-3.5'
  }`;

  const tileContent = (
    <>
      <AppIcon
        name={app.name}
        url={app.url}
        iconType={app.iconType}
        iconValue={app.iconValue}
        size={isCompact ? 'sm' : 'md'}
      />

      <div className="w-full text-center min-w-0">
        <div className="text-sm font-medium text-[var(--rhq-text)] truncate leading-snug">
          {app.name}
        </div>
      </div>
    </>
  );

  return (
    <div
      draggable={reorderEnabled}
      onDragStart={(e) => onDragStart(e, app.id)}
      onDragOver={(e) => onDragOver(e, app.id)}
      onDrop={(e) => onDrop(e, app.id)}
      onDragEnd={onDragEnd}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={containerClassName}
    >
      {/* Top-left lock or drag handle */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-2.5 left-2.5 z-10 text-[var(--rhq-text-muted)] transition-opacity duration-150 ${
          requiresPassword
            ? 'opacity-75'
            : reorderEnabled && hovered
              ? 'opacity-65'
              : 'opacity-0'
        }`}
      >
        {requiresPassword ? (
          <Lock className="w-3.5 h-3.5 text-[var(--rhq-accent)]" />
        ) : reorderEnabled ? (
          <GripVertical className="w-3.5 h-3.5" />
        ) : null}
      </span>

      {/* Quick actions top-right (Pin & Edit) rendered as siblings, never nested inside button/anchor */}
      <div
        className={`absolute top-2 right-2 z-10 flex items-center gap-1 transition-opacity duration-150 ${
          hovered || app.isPinned ? 'opacity-100' : 'opacity-0 group-focus-within:opacity-100'
        }`}
      >
        <button
          type="button"
          onClick={() => onTogglePin(app)}
          aria-label={app.isPinned ? `Unpin ${app.name}` : `Pin ${app.name}`}
          title={app.isPinned ? 'Unpin' : 'Pin'}
          className={`p-1.5 rounded-md transition-colors cursor-pointer ${
            app.isPinned
              ? 'text-[var(--rhq-accent)] hover:bg-[var(--rhq-accent-soft)]'
              : 'text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] hover:bg-[var(--rhq-surface-elevated)] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
          }`}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => onEdit(app)}
          aria-label={`Edit ${app.name}`}
          title="Edit application"
          className="p-1.5 rounded-md text-[var(--rhq-text-muted)] hover:text-[var(--rhq-text)] hover:bg-[var(--rhq-surface-elevated)] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-all cursor-pointer"
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Primary launch trigger */}
      {requiresPassword ? (
        <button
          type="button"
          title={app.description ? `${app.name} — ${app.description}` : app.name}
          onClick={() => onProtectedOpen(app)}
          className={`${triggerClassName} cursor-pointer`}
        >
          {tileContent}
        </button>
      ) : (
        <a
          href={safeHref}
          target="_blank"
          rel="noopener noreferrer"
          title={app.description ? `${app.name} — ${app.description}` : app.name}
          className={triggerClassName}
        >
          {tileContent}
        </a>
      )}
    </div>
  );
}
