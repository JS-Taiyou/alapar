import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Theme = "dark" | "light";

/**
 * Compact dark/light toggle styled to sit beside LocaleToggle in the sidebar.
 * Persists the choice to localStorage and updates the root data-theme attribute.
 * Shows a large tooltip on hover (desktop) or long-press (mobile).
 * The tooltip is portaled to <body> so it never gets clipped by the sidebar's overflow.
 */
export default function ThemeToggle({ className, large }: { className?: string; large?: boolean }) {
  const [theme, setTheme] = useState<Theme>("dark");
  const [showTooltip, setShowTooltip] = useState(false);
  const [tooltipPos, setTooltipPos] = useState({ top: 0, left: 0, transformY: "-100%" });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const current = document.documentElement.dataset.theme;
    if (current === "light" || current === "dark") setTheme(current);
  }, []);

  function toggle() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("alapar-theme", next);
    } catch (_) {}
  }

  function updateTooltipPosition() {
    if (buttonRef.current) {
      const rect = buttonRef.current.getBoundingClientRect();
      const tooltipHeight = 40;
      const tooltipWidth = 200;
      const spaceAbove = rect.top;
      const spaceBelow = window.innerHeight - rect.bottom;

      let top: number;
      let transformY: string;

      if (spaceAbove >= tooltipHeight + 8) {
        // Enough space above: show above the button
        top = rect.top - 8;
        transformY = "-100%";
      } else {
        // Not enough space above: show below the button
        top = rect.bottom + 8;
        transformY = "0";
      }

      // Horizontal: center on the button, but clamp to viewport edges
      let left = rect.left + rect.width / 2;
      const halfWidth = tooltipWidth / 2;
      if (left - halfWidth < 8) left = halfWidth + 8;
      if (left + halfWidth > window.innerWidth - 8) left = window.innerWidth - halfWidth - 8;

      setTooltipPos({ top, left, transformY });
    }
  }

  function handleMouseEnter() {
    updateTooltipPosition();
    setShowTooltip(true);
  }

  function handleTouchStart() {
    longPressTimer.current = setTimeout(() => {
      updateTooltipPosition();
      setShowTooltip(true);
    }, 500);
  }

  function handleTouchEnd() {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    setTimeout(() => setShowTooltip(false), 1500);
  }

  const label = theme === "dark" ? "Cambiar a modo diurno" : "Cambiar a modo oscuro";

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={() => setShowTooltip(false)}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        aria-label={label}
        className={`inline-flex items-center justify-center rounded-custom border border-[var(--color-border-custom)] bg-surface/80 transition-colors ${
          large ? "p-2.5 w-full" : "p-2"
        } ${
          theme === "dark"
            ? "text-amber-400 hover:text-amber-300 hover:bg-white/5"
            : "text-violet-600 hover:text-violet-700 hover:bg-black/5"
        } ${className ?? ""}`}
      >
        {theme === "dark" ? (
          <svg
            className={large ? "w-5 h-5" : "w-4 h-4"}
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z"
            />
          </svg>
        ) : (
          <svg
            className={large ? "w-5 h-5" : "w-4 h-4"}
            fill="currentColor"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"
            />
          </svg>
        )}
      </button>
      {showTooltip &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed px-3 py-2 bg-surface border border-[var(--color-border-custom)] rounded-custom shadow-overlay text-sm font-semibold text-[var(--color-text)] whitespace-nowrap z-[9999] animate-fade-in pointer-events-none"
            style={{
              top: tooltipPos.top,
              left: tooltipPos.left,
              transform: `translate(-50%, ${tooltipPos.transformY})`,
            }}
          >
            {label}
          </div>,
          document.body,
        )}
    </>
  );
}
