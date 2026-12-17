// Line icons for the panel and the settings page: 24-unit strokes in the text colour, hidden from assistive
// technology (the button around each one carries the label). Drawn for this project.
import type { ReactNode, SVGProps } from 'react';

type IconProps = { size?: number; className?: string };

function Svg({ size = 16, className = '', children }: IconProps & { children: ReactNode }) {
  const props: SVGProps<SVGSVGElement> = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  };
  return (
    <svg aria-hidden focusable="false" className={`shrink-0 ${className}`} {...props}>
      {children}
    </svg>
  );
}

/** New chat: a pen over an open square. */
export const NewChatIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M11 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" />
    <path d="M17.6 3.6a2 2 0 0 1 2.8 2.8L12 14.8l-3.5 1 1-3.5z" />
  </Svg>
);

/** Temporary chat: an eye struck through, for a chat that is not kept. */
export const TemporaryIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 3l18 18" />
    <path d="M10.6 5.1A9.7 9.7 0 0 1 12 5c5 0 8.5 4.3 9.5 7-.4 1-1.1 2.2-2.1 3.3M6.6 6.6C4.6 7.9 3.1 9.9 2.5 12c1 2.7 4.5 7 9.5 7 1.7 0 3.2-.5 4.5-1.2" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </Svg>
);

/** History: a clock with an arrow turning back. */
export const HistoryIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5" />
    <path d="M3.5 4v4.5H8M12 7.5V12l3 2" />
  </Svg>
);

export const PlusIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);

export const SettingsIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M18.8 9.7L21.4 10.1V13.9L18.8 14.3L18.4 15.2L20 17.3L17.3 20L15.2 18.4L14.3 18.8L13.9 21.4H10.1L9.7 18.8L8.8 18.4L6.7 20L4 17.3L5.6 15.2L5.2 14.3L2.6 13.9V10.1L5.2 9.7L5.6 8.8L4 6.7L6.7 4L8.8 5.6L9.7 5.2L10.1 2.6H13.9L14.3 5.2L15.2 5.6L17.3 4L20 6.7L18.4 8.8Z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);

export const CloseIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Svg>
);

export const MicIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </Svg>
);

/** A muted microphone: the mic with a line through it. */
export const MicOffIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16" />
  </Svg>
);

/** Switches to light: a sun. */
export const SunIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </Svg>
);

/** Switches to dark: a moon. */
export const MoonIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </Svg>
);

/** The voice agent: a sound wave. */
export const VoiceIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />
  </Svg>
);

export const SendIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </Svg>
);

export const StopIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />
  </Svg>
);

export const PencilIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4" />
  </Svg>
);

/** Copy: two overlapping sheets. */
export const CopyIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
  </Svg>
);

/** Restart from a message: an arrow turning back on itself. */
export const RestartIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 12a8 8 0 1 0 2.3-5.7L4 8.5" />
    <path d="M4 4v4.5h4.5" />
  </Svg>
);

/** Jump to the latest message. */
export const ArrowDownIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 5v14M6 13l6 6 6-6" />
  </Svg>
);

export const DownloadIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
  </Svg>
);

export const ListIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
  </Svg>
);

/** Show a hidden value: an open eye. */
export const EyeIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);

/** Hide it again: the eye struck through. */
export const EyeOffIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
    <circle cx="12" cy="12" r="3" />
    <path d="M4 4l16 16" />
  </Svg>
);

export const TrashIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
  </Svg>
);

/** Work in progress: three quarters of a ring, spun by the caller. */
/** A pinned shortcut: a five-pointed star, filled when pinned. */
export const StarIcon = ({ filled = false, ...p }: IconProps & { filled?: boolean }) => (
  <Svg {...p}>
    <path
      d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.85L12 16.9l-5.25 2.75 1-5.85L3.5 9.7l5.9-.9z"
      fill={filled ? 'currentColor' : 'none'}
    />
  </Svg>
);

export const SpinnerIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3a9 9 0 1 0 9 9" />
  </Svg>
);

export const ChevronIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 6l6 6-6 6" />
  </Svg>
);

export const CheckIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12l5 5 9-10" />
  </Svg>
);

export const FileIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </Svg>
);

/** A keyboard: Settings → General → Keyboard shortcut. */
export const KeyboardIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="6" width="18" height="12" rx="2" />
    <path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10" />
  </Svg>
);

/** The brand's mark (icon-128.png, the toolbar icon). */
/** The browser's Extensions button, as Chrome draws it: a rounded square with bumps on the top and right, a notch on the left. */
export const ExtensionsIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5.5 7h3.7a1.8 1.8 0 0 1 3.6 0h3.7a1.5 1.5 0 0 1 1.5 1.5v3.3a1.8 1.8 0 0 1 0 3.6V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19v-2.8a2.4 2.4 0 0 0 0-4.8V8.5A1.5 1.5 0 0 1 5.5 7z" />
  </Svg>
);

/** The Extensions button as Edge draws it: a rounded square with bumps on the top, left and bottom, a notch on the right. */
export const EdgeExtensionsIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8.5 6H11A2 2 0 0 1 15 6h2.5A1.5 1.5 0 0 1 19 7.5V10a2 2 0 0 0 0 4v2.5a1.5 1.5 0 0 1-1.5 1.5H15a2 2 0 0 1-4 0H8.5A1.5 1.5 0 0 1 7 16.5V14a2 2 0 0 1 0-4V7.5A1.5 1.5 0 0 1 8.5 6z" />
  </Svg>
);

/** Chrome's pin in the Extensions menu: a pushpin. */
export const PinIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 3h8M9 3v6l-3 4h12l-3-4V3M12 13v8" />
  </Svg>
);

/** Edge's pin in the Extensions menu: the same pushpin, slanted with its head to the top right. */
export const SlantedPinIcon = (p: IconProps) => (
  <Svg {...p}>
    <path transform="rotate(45 12 12)" d="M8 3h8M9 3v6l-3 4h12l-3-4V3M12 13v8" />
  </Svg>
);

export function LogoMark({ size = 20, className = '' }: { size?: number; className?: string }) {
  return <img src="/icon-128.png" alt="" width={size} height={size} className={`shrink-0 ${className}`} />;
}

/** The brand's horizontal logo: Kinetic Scaling's mark and "Bash AI", drawn as text so it stays sharp at any size. */
export function Logo({ height = 28, className = '' }: { height?: number; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`} style={{ height }}>
      <LogoMark size={height} />
      <span className="flex flex-col justify-center leading-none">
        <span className="font-sans font-semibold tracking-tight" style={{ fontSize: height * 0.62 }}>
          Bash AI
        </span>
        <span className="font-sans uppercase tracking-[0.18em] text-nb-muted" style={{ fontSize: height * 0.26 }}>
          Kinetic Scaling
        </span>
      </span>
    </span>
  );
}

/** The chat (the side views' first button). */
export const ChatIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M4 5h16v11H8l-4 4V5Z" />
  </Svg>
);

/** Page comments: a marker dropped on a place. */
export const MarkerIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11Z" />
    <circle cx="12" cy="10" r="2.2" />
  </Svg>
);

/** A link (a share link). */
export const LinkIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </Svg>
);

/** My tasks: checks beside lines. */
export const TasksIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m4 7 2 2 3-3M4 15l2 2 3-3M12 8h8M12 16h8" />
  </Svg>
);

/** Meeting prep: a calendar page with a check. */
export const CalendarIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4" y="5" width="16" height="15" rx="2" />
    <path d="M4 10h16M9 3v4M15 3v4m-5.5 8 2 2 3.5-3.5" />
  </Svg>
);

/** A clock inside a turning arrow: a job done on a schedule. */
export const AutomationIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M20 12a8 8 0 1 1-2.6-5.9M20 3.5V8h-4.5" />
    <path d="M12 8.5V12l2.5 1.6" />
  </Svg>
);

export const PauseIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M9 6v12M15 6v12" />
  </Svg>
);

/** A phone handset: Bash AI in a meeting by phone. */
export const PhoneIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 4h3.5l1.5 4-2.2 1.4a11 11 0 0 0 6.8 6.8L16 14l4 1.5V19a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1Z" />
  </Svg>
);

/** A video camera: a Google Meet call. */
export const VideoIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="6" width="13" height="12" rx="2.5" />
    <path d="m16 10.5 5-3v9l-5-3" />
  </Svg>
);

/** ClickUp lists: stacked rows. */
export const ListsIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4" y="4" width="16" height="5" rx="1.5" />
    <rect x="4" y="11" width="16" height="5" rx="1.5" />
    <path d="M4 20h10" />
  </Svg>
);

/** Quality Checks: a shield with a check. */
export const ShieldIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12 3 5 6v6c0 4 3 7.5 7 9 4-1.5 7-5 7-9V6l-7-3Z" />
    <path d="m9 12 2 2 4-4" />
  </Svg>
);

/** Churn risk: a line going down. */
export const TrendDownIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 7l6 6 4-4 8 8M21 11v6h-6" />
  </Svg>
);

/** Ad videos: a film frame with a play mark. */
export const FilmIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="m10 9 5 3-5 3V9Z" />
  </Svg>
);

/** Play: a triangle pointing right. */
export const PlayIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
  </Svg>
);
