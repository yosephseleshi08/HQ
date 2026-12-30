import { useEffect, useState } from 'react';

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
