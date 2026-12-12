// A small set of hand-drawn line icons
type P = { size?: number };

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
});

// "back/forward" arrows are mirrored in right-to-left (global.css, data-rtl-flip)
export const ChevronLeft = ({ size = 16 }: P) => (
  <svg {...base(size)} data-rtl-flip="">
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </svg>
);

export const ChevronRight = ({ size = 16 }: P) => (
  <svg {...base(size)} data-rtl-flip="">
    <path d="M6 3.5 10.5 8 6 12.5" />
  </svg>
);

/** a tick: a completed task */
export const Check = ({ size = 12 }: P) => (
  <svg {...base(size)} strokeWidth={2.25}>
    <path d="M3.5 8.4 6.6 11.4 12.5 4.9" />
  </svg>
);

/** tasks: a ticked circle */
export const Tasks = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M5.5 8.2 7.3 10 10.6 6.3" />
  </svg>
);

export const Refresh = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M13 8a5 5 0 1 1-1.5-3.6" />
    <path d="M13 2.5V5h-2.5" />
  </svg>
);

/** the side panel: a window with a strip at the start edge */
export const Panel = ({ size = 16 }: P) => (
  <svg {...base(size)} data-rtl-flip="">
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
    <path d="M6 2.75v10.5" />
  </svg>
);

export const ChevronDown = ({ size = 12 }: P) => (
  <svg {...base(size)}>
    <path d="M3.5 6 8 10.5 12.5 6" />
  </svg>
);

/** settings sections */
export const Contrast = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 2v12M8 5.2h5.2M8 8h6M8 10.8h5.2" />
  </svg>
);

export const CalendarDays = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <rect x="2" y="3" width="12" height="11" rx="2" />
    <path d="M2 6.6h12M5.4 1.6v2.8M10.6 1.6v2.8" />
  </svg>
);

export const Bell = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M4 11V7.4a4 4 0 0 1 8 0V11l1.2 1.4H2.8L4 11Z" />
    <path d="M6.6 14.2a1.6 1.6 0 0 0 2.8 0" />
  </svg>
);

export const Bolt = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M9 1.8 3.6 9H8l-1 5.2L12.4 7H8l1-5.2Z" />
  </svg>
);

export const Help = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M6.3 6.4a1.8 1.8 0 1 1 2.6 1.6c-.6.3-.9.7-.9 1.3M8 11.5v.1" />
  </svg>
);

export const Plus = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);

export const Sparkle = ({ size = 15 }: P) => (
  <svg {...base(size)}>
    <path d="M8 3.3 9.2 6.8 12.7 8 9.2 9.2 8 12.7 6.8 9.2 3.3 8 6.8 6.8z" />
  </svg>
);

export const Close = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </svg>
);

export const Video = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <rect x="1.75" y="4.25" width="9" height="7.5" rx="1.75" />
    <path d="m10.75 7 3.5-2.25v6.5L10.75 9" />
  </svg>
);

export const Paperclip = ({ size = 14 }: P) => (
  <svg {...base(size)}>
    <path d="M13 7.5 8 12.5a3.2 3.2 0 0 1-4.5-4.5L9 2.5a2.1 2.1 0 0 1 3 3L6.5 11a1 1 0 0 1-1.5-1.5L10 4.5" />
  </svg>
);

export const MapPin = ({ size = 14 }: P) => (
  <svg {...base(size)}>
    <path d="M8 14.5s4.5-4.2 4.5-7.8a4.5 4.5 0 0 0-9 0c0 3.6 4.5 7.8 4.5 7.8Z" />
    <circle cx="8" cy="6.6" r="1.6" />
  </svg>
);

export const External = ({ size = 14 }: P) => (
  <svg {...base(size)}>
    <path d="M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5" />
  </svg>
);

export const Repeat = ({ size = 12 }: P) => (
  <svg {...base(size)}>
    <path d="M3 7V6a2 2 0 0 1 2-2h7.5M10.5 2 12.5 4l-2 2M13 9v1a2 2 0 0 1-2 2H3.5M5.5 14l-2-2 2-2" />
  </svg>
);

/** triangle with an exclamation mark: event overlap */
export const Warning = ({ size = 12 }: P) => (
  <svg {...base(size)}>
    <path d="M8 2.5 14 13H2L8 2.5ZM8 6.5v3M8 11.3v.2" />
  </svg>
);

export const Sun = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="3" />
    <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
  </svg>
);

export const Moon = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5Z" />
  </svg>
);

export const Auto = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M8 2.5v11a5.5 5.5 0 0 0 0-11Z" fill="currentColor" />
  </svg>
);

export const Gear = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="2.2" />
    <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M3.6 12.4l1.1-1.1M11.3 4.7l1.1-1.1" />
    <circle cx="8" cy="8" r="4.4" />
  </svg>
);

/** "Free time": a clock */
export const Clock = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M8 4.75V8l2.25 1.5" />
  </svg>
);

/** quiet sounds on: a speaker with two waves */
export const Speaker = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M7.3 3.3 4 6H2v4h2l3.3 2.7z" />
    <path d="M10.3 5.7a3.3 3.3 0 0 1 0 4.6M12.3 3.7a6 6 0 0 1 0 8.6" />
  </svg>
);

/** quiet sounds off: a speaker with a cross */
export const SpeakerOff = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M7.3 3.3 4 6H2v4h2l3.3 2.7z" />
    <path d="m10.7 6 3.3 4M14 6l-3.3 4" />
  </svg>
);

/** the widget to its compact view: arrows pointing in */
export const Shrink = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M2.7 9.3h4v4M13.3 6.7h-4v-4M9.3 6.7 14 2M2 14l4.7-4.7" />
  </svg>
);

/** the widget to its full view: arrows pointing out */
export const Grow = ({ size = 16 }: P) => (
  <svg {...base(size)}>
    <path d="M9.3 2.7h4v4M6.7 13.3h-4v-4M13.3 2.7 8.7 7.3M2.7 13.3l4.6-4.6" />
  </svg>
);
