'use client';

type AppIconMarkProps = {
  size?: number;
  className?: string;
};

/**
 * NewMind 应用图标渲染组件
 */
export default function AppIconMark({
  size = 24,
  className = '',
}: AppIconMarkProps) {
  const radius = Math.max(6, Math.round(size * 0.228));

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/icons/app-icon.svg"
      alt="NewMind"
      width={size}
      height={size}
      draggable={false}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
      }}
      className={`shrink-0 select-none shadow-[0_2px_6px_rgba(15,23,42,0.12)] ${className}`}
    />
  );
}
