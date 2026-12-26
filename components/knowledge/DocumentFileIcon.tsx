'use client';

import { Globe, PenLine } from 'lucide-react';

type DocumentFileIconProps = {
  sourceType?: string;
  fileType?: string;
  fileName?: string;
  size?: 'sm' | 'md';
};

type BadgeStyle = {
  label: string;
  color: string;
};

function resolveBadge(sourceType?: string, fileType?: string, fileName?: string): BadgeStyle {
  const st = (sourceType || '').toLowerCase();
  if (st === 'url') return { label: 'URL', color: '#0f766e' };
  if (st === 'manual') return { label: 'TXT', color: '#6366f1' };

  const rawExt = (
    fileType ||
    (fileName && fileName.includes('.') ? fileName.split('.').pop() : '') ||
    ''
  )
    .replace(/^\./, '')
    .toLowerCase()
    .trim();

  if (rawExt === 'pdf') return { label: 'PDF', color: '#dc2626' };
  if (rawExt === 'doc' || rawExt === 'docx') return { label: 'DOC', color: '#2563eb' };
  if (rawExt === 'xls' || rawExt === 'xlsx' || rawExt === 'csv') {
    return { label: rawExt === 'csv' ? 'CSV' : 'XLS', color: '#059669' };
  }
  if (rawExt === 'ppt' || rawExt === 'pptx') return { label: 'PPT', color: '#ea580c' };
  if (rawExt === 'md' || rawExt === 'markdown') return { label: 'MD', color: '#4f46e5' };
  if (rawExt === 'json') return { label: 'JSON', color: '#ca8a04' };
  if (rawExt === 'html' || rawExt === 'htm') return { label: 'HTML', color: '#0284c7' };
  if (rawExt === 'txt' || rawExt === 'log') return { label: 'TXT', color: '#64748b' };
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(rawExt)) {
    return { label: 'IMG', color: '#9333ea' };
  }
  if (rawExt === 'manual') return { label: 'TXT', color: '#6366f1' };
  if (rawExt === 'url') return { label: 'URL', color: '#0f766e' };

  return { label: (rawExt || 'FILE').slice(0, 4).toUpperCase(), color: '#64748b' };
}

export default function DocumentFileIcon({
  sourceType,
  fileType,
  fileName,
  size = 'md',
}: DocumentFileIconProps) {
  const st = (sourceType || '').toLowerCase();
  const badge = resolveBadge(sourceType, fileType, fileName);
  const isSm = size === 'sm';

  return (
    <span
      className={`relative inline-flex shrink-0 select-none ${
        isSm ? 'h-[31px] w-[26px]' : 'h-[38px] w-[32px]'
      }`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 32 38"
        fill="none"
        className="h-full w-full"
      >
        <path
          d="M6 1.5h13L28.5 11v22A3.5 3.5 0 0 1 25 36.5H6A3.5 3.5 0 0 1 2.5 33V5A3.5 3.5 0 0 1 6 1.5Z"
          className="fill-[var(--surface-elevated)] stroke-[var(--border-control)]"
          strokeWidth="1.25"
        />
        <path
          d="M19 1.5V8a3 3 0 0 0 3 3h6.5"
          className="fill-[var(--surface-subtle)] stroke-[var(--border-control)]"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path
          d="M8 14h9M8 18h14"
          className="stroke-gray-300 dark:stroke-gray-600"
          strokeWidth="1.35"
          strokeLinecap="round"
        />
      </svg>

      <span
        style={{ backgroundColor: badge.color }}
        className={`absolute bottom-[1px] right-[1px] flex items-center justify-center rounded-[4px] font-bold tracking-tight text-white shadow-2xs ${
          isSm
            ? 'h-[13px] min-w-[20px] px-1 text-[7.5px] leading-none'
            : 'h-[16px] min-w-[24px] px-1 text-[8.5px] leading-none'
        }`}
      >
        {st === 'url' ? (
          <Globe className={isSm ? 'h-2.5 w-2.5' : 'h-3 w-3'} strokeWidth={2.2} />
        ) : st === 'manual' ? (
          <PenLine className={isSm ? 'h-2.5 w-2.5' : 'h-3 w-3'} strokeWidth={2.2} />
        ) : (
          badge.label
        )}
      </span>
    </span>
  );
}
