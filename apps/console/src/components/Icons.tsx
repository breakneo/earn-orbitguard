import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

export function OrbitEmblem(props: IconProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      width={30}
      height={30}
      {...props}
    >
      <circle
        cx="16"
        cy="16"
        r="13.5"
        stroke="currentColor"
        strokeOpacity="0.28"
        strokeWidth="1.5"
      />
      <path
        d="M16 5.5L24.5 9.8V16.6C24.5 21.6 20.9 25.6 16 27.2C11.1 25.6 7.5 21.6 7.5 16.6V9.8L16 5.5Z"
        stroke="currentColor"
        strokeWidth="1.75"
        fill="rgba(56, 189, 248, 0.1)"
      />
      <circle cx="16" cy="16" r="3" fill="#34D399" />
    </svg>
  );
}

export function ShieldCheckIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={16}
      height={16}
      {...props}
    >
      <path
        d="M10 2.5L16.5 5.2V10.1C16.5 14 13.7 16.9 10 18C6.3 16.9 3.5 14 3.5 10.1V5.2L10 2.5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M7.2 10.2L9.2 12.1L13.1 8.1"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={16}
      height={16}
      {...props}
    >
      <rect
        x="4.2"
        y="9"
        width="11.6"
        height="8.2"
        rx="1.8"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M6.8 9V6.4C6.8 4.6 8.2 3.2 10 3.2C11.8 3.2 13.2 4.6 13.2 6.4V9"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function KeyIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={16}
      height={16}
      {...props}
    >
      <circle
        cx="7.2"
        cy="10"
        r="3.4"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M10.6 10H17.2M14.4 10V12.6M16.8 10V11.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ShieldAlertIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={16}
      height={16}
      {...props}
    >
      <path
        d="M10 2.5L16.5 5.2V10.1C16.5 14 13.7 16.9 10 18C6.3 16.9 3.5 14 3.5 10.1V5.2L10 2.5Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M10 7V10.6M10 13.4H10.01"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function CheckCircleIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={15}
      height={15}
      {...props}
    >
      <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M6.8 10.1L9 12.2L13.3 7.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function XCircleIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={15}
      height={15}
      {...props}
    >
      <circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M7.5 7.5L12.5 12.5M12.5 7.5L7.5 12.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ExternalLinkIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width={13}
      height={13}
      {...props}
    >
      <path
        d="M6.2 3.5H12.5V9.8M12.3 3.7L4.5 11.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={15}
      height={15}
      {...props}
    >
      <path
        d="M15.8 9.2A5.9 5.9 0 1 0 14.3 14M15.8 4.6V9.2H11.2"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      width={14}
      height={14}
      {...props}
    >
      <rect
        x="5.5"
        y="5.5"
        width="7.5"
        height="7.5"
        rx="1.2"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M3.8 10.5H3.2C2.5 10.5 2 10 2 9.3V3.2C2 2.5 2.5 2 3.2 2H9.3C10 2 10.5 2.5 10.5 3.2V3.8"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SignalIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={15}
      height={15}
      {...props}
    >
      <circle cx="10" cy="10" r="2.2" fill="currentColor" />
      <path
        d="M6.3 6.3a5.2 5.2 0 0 0 0 7.4M13.7 6.3a5.2 5.2 0 0 1 0 7.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SlidersIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={15}
      height={15}
      {...props}
    >
      <path
        d="M3.5 6H16.5M3.5 14H16.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="7.5" cy="6" r="2.1" fill="#0d131f" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="12.8" cy="14" r="2.1" fill="#0d131f" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

export function CodeIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={15}
      height={15}
      {...props}
    >
      <path
        d="M7 6.5L3.5 10L7 13.5M13 6.5L16.5 10L13 13.5M11.2 4.8L8.8 15.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function PlayIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={14}
      height={14}
      {...props}
    >
      <path
        d="M6 4.5L15.5 10L6 15.5V4.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function StopIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={14}
      height={14}
      {...props}
    >
      <rect x="5" y="5" width="10" height="10" rx="1.6" fill="currentColor" />
    </svg>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={16}
      height={16}
      {...props}
    >
      <path
        d="M5.5 5.5L14.5 14.5M14.5 5.5L5.5 14.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={14}
      height={14}
      {...props}
    >
      <path
        d="M10 4.5V15.5M4.5 10H15.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function BoltIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={16}
      height={16}
      {...props}
    >
      <path
        d="M11 2.8L4.8 11H10L9 17.2L15.2 9H10L11 2.8Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function VaultIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={15}
      height={15}
      {...props}
    >
      <rect
        x="3"
        y="4"
        width="14"
        height="12"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <circle cx="10" cy="10" r="2.7" stroke="currentColor" strokeWidth="1.45" />
      <path
        d="M10 7.3V5.8M10 14.2V12.7M7.3 10H5.8M14.2 10H12.7"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function SendIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={14}
      height={14}
      {...props}
    >
      <path
        d="M3.2 9.6L16.6 3.6L12.6 16.8L9.5 11.4L3.2 9.6Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={14}
      height={14}
      {...props}
    >
      <path
        d="M10 3.5V12.2M6.5 9.2L10 12.7L13.5 9.2M4 15.8H16"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function UploadIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={14}
      height={14}
      {...props}
    >
      <path
        d="M10 12.7V4M6.5 7.5L10 4L13.5 7.5M4 15.8H16"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function TerminalIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      width={15}
      height={15}
      {...props}
    >
      <rect
        x="2.8"
        y="4"
        width="14.4"
        height="12"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M6.2 8.2L8.8 10.2L6.2 12.2M10.4 12.2H13.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
