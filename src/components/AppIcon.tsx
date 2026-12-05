import { useEffect, useState } from 'react';
import type { IconType } from '../types';

interface AppIconProps {
  name: string;
  url?: string;
  iconType: IconType;
  iconValue: string;
  size?: 'md' | 'sm' | 'lg';
}

function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'A';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

function resolveAccentColor(iconValue: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(iconValue)) {
    return iconValue;
  }
  return '#4C8BF5';
}

function getHostname(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function KnownBrandMark({ host, sizeClass }: { host: string; sizeClass: string }) {
  if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
    return (
      <svg viewBox="0 0 24 24" className={sizeClass} aria-hidden="true">
        <rect x="2" y="5" width="20" height="14" rx="4.5" fill="#FF0000" />
        <path d="M10 9.2L15.6 12L10 14.8V9.2Z" fill="#FFFFFF" />
      </svg>
    );
  }

  if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
    return (
      <svg viewBox="0 0 24 24" className={sizeClass} aria-hidden="true">
        <defs>
          <linearGradient id="ig-grad" x1="0" y1="24" x2="24" y2="0" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F58529" />
            <stop offset="45%" stopColor="#DD2A7B" />
            <stop offset="100%" stopColor="#515BD4" />
          </linearGradient>
        </defs>
        <rect x="3" y="3" width="18" height="18" rx="5" fill="url(#ig-grad)" />
        <rect x="6.5" y="6.5" width="11" height="11" rx="3.2" fill="none" stroke="#FFFFFF" strokeWidth="1.6" />
        <circle cx="12" cy="12" r="2.6" fill="none" stroke="#FFFFFF" strokeWidth="1.6" />
        <circle cx="15.8" cy="8.2" r="0.9" fill="#FFFFFF" />
      </svg>
    );
  }

  if (host === 'gemini.google.com') {
    return (
      <svg viewBox="0 0 24 24" className={sizeClass} aria-hidden="true">
        <defs>
          <linearGradient id="gemini-grad" x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#4E8EFF" />
            <stop offset="55%" stopColor="#8A6CFF" />
            <stop offset="100%" stopColor="#D96570" />
          </linearGradient>
        </defs>
        <path
          d="M12 2.5C12.8 7.5 16.5 11.2 21.5 12C16.5 12.8 12.8 16.5 12 21.5C11.2 16.5 7.5 12.8 2.5 12C7.5 11.2 11.2 7.5 12 2.5Z"
          fill="url(#gemini-grad)"
        />
      </svg>
    );
  }

  if (host === 'chatgpt.com' || host === 'chat.openai.com' || host === 'openai.com') {
    return (
      <svg viewBox="0 0 24 24" className={sizeClass} aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" fill="#10A37F" />
        <path
          d="M12 6.8C13.7 6.8 15.1 7.7 15.8 9.1C16.9 9.5 17.7 10.6 17.7 11.9C17.7 13.1 17 14.1 16 14.6C15.9 16.1 14.7 17.3 13.2 17.4C12.1 17.5 11 17 10.4 16.2C9.1 16.5 7.7 15.8 7.1 14.6C6.4 13.3 6.8 11.7 7.9 10.8C7.8 9.2 8.9 7.8 10.5 7.4C11 7 11.5 6.8 12 6.8Z"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="1.4"
        />
      </svg>
    );
  }

  if (host === 'chat.deepseek.com' || host.endsWith('deepseek.com')) {
    return (
      <svg viewBox="0 0 24 24" className={sizeClass} aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" fill="#4D6BFE" />
        <path
          d="M7.5 13.5C8.5 10.3 11.4 8.5 14.7 9C15.8 9.2 16.6 9.8 17 10.7C15.6 10.7 14.5 11.3 14 12.4C15.1 12.4 16 13.1 16.3 14.1C14.7 15.7 12.1 16.2 9.9 15.3C8.8 14.9 8 14.3 7.5 13.5Z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  return null;
}

export function AppIcon({ name, url, iconType, iconValue, size = 'md' }: AppIconProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [iconValue, iconType]);

  const boxSize =
    size === 'lg'
      ? 'w-16 h-16 rounded-2xl'
      : size === 'sm'
        ? 'w-11 h-11 rounded-xl'
        : 'w-14 h-14 rounded-2xl';

  const imgSize = size === 'lg' ? 'w-9 h-9' : size === 'sm' ? 'w-6 h-6' : 'w-8 h-8';
  const textSize = size === 'lg' ? 'text-lg' : size === 'sm' ? 'text-xs' : 'text-base';

  const hasImageData =
    !imgFailed &&
    (iconType === 'upload' || iconType === 'favicon') &&
    (iconValue.startsWith('data:image/') ||
      (iconType === 'upload' &&
        (iconValue.startsWith('https://') || iconValue.startsWith('http://'))));

  if (hasImageData) {
    return (
      <div
        className={`${boxSize} flex items-center justify-center border border-[var(--rhq-border)] bg-[var(--rhq-surface-elevated)] shrink-0 overflow-hidden`}
      >
        <img
          src={iconValue}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className={`${imgSize} object-contain rounded-md select-none`}
          draggable={false}
        />
      </div>
    );
  }

  const host = getHostname(url);
  if (iconType === 'favicon' && host) {
    const brandIcon = <KnownBrandMark host={host} sizeClass={imgSize} />;
    if (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'instagram.com' ||
      host.endsWith('.instagram.com') ||
      host === 'gemini.google.com' ||
      host === 'chatgpt.com' ||
      host === 'chat.openai.com' ||
      host === 'openai.com' ||
      host === 'chat.deepseek.com' ||
      host.endsWith('deepseek.com')
    ) {
      return (
        <div
          className={`${boxSize} flex items-center justify-center border border-[var(--rhq-border)] bg-[var(--rhq-surface-elevated)] shrink-0 overflow-hidden`}
        >
          {brandIcon}
        </div>
      );
    }
  }

  const color = resolveAccentColor(iconValue);

  return (
    <div
      className={`${boxSize} flex items-center justify-center border border-[var(--rhq-border)] shrink-0 select-none font-semibold tracking-tight ${textSize}`}
      style={{
        backgroundColor: `${color}20`,
        color,
      }}
      aria-hidden="true"
    >
      {getInitials(name)}
    </div>
  );
}
