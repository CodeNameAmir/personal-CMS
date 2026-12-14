import React from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
}

export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 30, className = '' }) => {
  return (
    <span className={`inline-flex items-center justify-center shrink-0 ${className}`}>
      <img
        src="/assets/aistudio/logo_7d3f232b.png"
        alt=""
        width={size}
        height={size}
        aria-hidden="true"
        className="shrink-0 block dark:hidden rounded-md object-contain"
      />
      <svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        className="shrink-0 hidden dark:block"
        aria-hidden="true"
      >
        <rect x="10" y="4.5" width="31" height="39" rx="4.5" fill="var(--logo-bg)" />
        <path
          d="M14.5 5.5H16.5V42.5H14.5A3.5 3.5 0 0 1 11 39V9A3.5 3.5 0 0 1 14.5 5.5Z"
          fill="var(--logo-spine)"
        />
        <rect x="16.2" y="5.5" width="0.8" height="37" fill="var(--logo-divider)" />
        <rect
          x="10"
          y="4.5"
          width="31"
          height="39"
          rx="4.5"
          fill="none"
          stroke="var(--logo-stroke)"
          strokeWidth="2.1"
        />
        <rect x="6.5" y="10.2" width="7.2" height="2.2" rx="1.1" fill="var(--logo-stroke)" />
        <rect x="6.5" y="17.2" width="7.2" height="2.2" rx="1.1" fill="var(--logo-stroke)" />
        <rect x="6.5" y="28.6" width="7.2" height="2.2" rx="1.1" fill="var(--logo-stroke)" />
        <rect x="6.5" y="35.6" width="7.2" height="2.2" rx="1.1" fill="var(--logo-stroke)" />
        <rect x="30.8" y="8" width="7.4" height="7.4" rx="1.6" fill="#2563EB" />
        <path
          d="M34.5 9.8V13.6M32.6 11.7H36.4"
          stroke="#FFFFFF"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
        <circle cx="20.6" cy="19.6" r="1.8" fill="#3B82F6" />
        <rect x="24.5" y="18.6" width="12.2" height="2" rx="1" fill="var(--logo-bar)" />
        <path
          d="M25.6 22.2H32.4A1.1 1.1 0 0 1 33.5 23.3A1.1 1.1 0 0 1 32.4 24.4H25.6L24.5 23.3Z"
          fill="var(--logo-tag)"
        />
        <circle cx="20.6" cy="27.2" r="1.8" fill="#10B981" />
        <rect x="24.5" y="26.2" width="12.2" height="2" rx="1" fill="var(--logo-bar)" />
        <path
          d="M25.6 29.8H29.8A1 1 0 0 1 30.8 30.8V31A1 1 0 0 1 29.8 32H25.6L24.5 30.9Z"
          fill="var(--logo-tag)"
        />
        <path
          d="M32.6 29.8H36A1 1 0 0 1 37 30.8V31A1 1 0 0 1 36 32H32.6L31.6 30.9Z"
          fill="var(--logo-tag)"
        />
        <circle cx="20.6" cy="34.8" r="1.8" fill="#8B5CF6" />
        <rect x="24.5" y="33.8" width="12.2" height="2" rx="1" fill="var(--logo-bar)" />
        <path
          d="M25.6 37.4H32.4A1.1 1.1 0 0 1 33.5 38.5A1.1 1.1 0 0 1 32.4 39.6H25.6L24.5 38.5Z"
          fill="var(--logo-tag)"
        />
      </svg>
    </span>
  );
};
