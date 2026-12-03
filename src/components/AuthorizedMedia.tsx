import React from 'react';
import { useAuthorizedMediaUrl } from '../lib/apiClient';

export function AuthorizedVideo({
  src,
  className,
}: {
  src?: string | null;
  className?: string;
}) {
  const signed = useAuthorizedMediaUrl(src);
  if (!src) return null;
  if (!signed) {
    return (
      <div className={`${className || ''} flex items-center justify-center text-xs text-white/60`}>
        جارٍ التحقق من صلاحية التشغيل...
      </div>
    );
  }
  return <video controls src={signed} className={className} />;
}

export function AuthorizedAudio({
  src,
  className,
}: {
  src?: string | null;
  className?: string;
}) {
  const signed = useAuthorizedMediaUrl(src);
  if (!src || !signed) return null;
  return <audio controls src={signed} className={className} />;
}

export function AuthorizedDownloadLink({
  href,
  className,
  children,
}: {
  href?: string | null;
  className?: string;
  children: React.ReactNode;
}) {
  const signed = useAuthorizedMediaUrl(href);
  if (!href || !signed) return null;
  return (
    <a href={signed} download className={className}>
      {children}
    </a>
  );
}
