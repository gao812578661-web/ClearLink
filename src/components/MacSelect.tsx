import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface MacSelectOption {
  value: string;
  label: string;
  meta?: string;
  metaColor?: string;
}

interface MacSelectProps {
  value: string;
  options: MacSelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel?: string;
  title?: string;
  className?: string;
  triggerStyle?: React.CSSProperties;
}

export const MacSelect: React.FC<MacSelectProps> = ({
  value,
  options,
  onChange,
  disabled = false,
  ariaLabel,
  title,
  className = "",
  triggerStyle,
}) => {
  const [open, setOpen] = useState(false);
  const [menuRect, setMenuRect] = useState<{
    left: number;
    width: number;
    top?: number;
    bottom?: number;
    maxH: number;
  } | null>(null);

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = options.find((o) => o.value === value) ?? options[0] ?? null;

  useEffect(() => {
    if (!open) return;

    const updatePos = () => {
      const btn = btnRef.current;
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const spaceBelow = window.innerHeight - r.bottom - 8;
      const spaceAbove = r.top - 8;
      const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
      const width = Math.max(r.width, 180);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));

      if (openUp) {
        setMenuRect({
          left,
          width,
          bottom: window.innerHeight - r.top + 4,
          maxH: Math.min(240, spaceAbove),
        });
      } else {
        setMenuRect({
          left,
          width,
          top: r.bottom + 4,
          maxH: Math.min(240, spaceBelow),
        });
      }
    };

    updatePos();

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };

    const handleScroll = (e: Event) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) {
        return;
      }
      setOpen(false);
    };

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", handleScroll, true);

    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        title={title ?? selectedOption?.label}
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={`inline-flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl text-[12px] font-medium border outline-none cursor-pointer disabled:opacity-55 transition-colors text-left ${className}`}
        style={{
          backgroundColor: "var(--bg-subtle)",
          borderColor: open ? "var(--accent)" : "var(--border-hairline)",
          color: "var(--text-primary)",
          ...triggerStyle,
        }}
      >
        <span className="truncate min-w-0 flex-1">
          {selectedOption ? selectedOption.label : "暂无可选项"}
        </span>
        <span className="inline-flex items-center gap-1.5 shrink-0">
          {selectedOption?.meta && (
            <span
              className="text-[11px] font-mono"
              style={{ color: selectedOption.metaColor ?? "var(--text-tertiary)" }}
            >
              {selectedOption.meta}
            </span>
          )}
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform ${open ? "rotate-180" : ""}`}
            style={{ color: "var(--text-tertiary)" }}
          />
        </span>
      </button>

      {open && menuRect && (
        <div
          ref={menuRef}
          role="listbox"
          className="fixed z-[90] rounded-xl border py-1 shadow-2xl backdrop-blur-xl overflow-y-auto"
          style={{
            left: `${menuRect.left}px`,
            width: `${menuRect.width}px`,
            top: menuRect.top !== undefined ? `${menuRect.top}px` : undefined,
            bottom: menuRect.bottom !== undefined ? `${menuRect.bottom}px` : undefined,
            maxHeight: `${menuRect.maxH}px`,
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-strong)",
            boxShadow: "0 12px 36px rgba(0, 0, 0, 0.35)",
          }}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  setOpen(false);
                  if (opt.value !== value) {
                    onChange(opt.value);
                  }
                }}
                className="w-full px-3 py-1.5 text-left text-[12px] flex items-center justify-between gap-2 transition-colors cursor-pointer hover:bg-black/5 dark:hover:bg-white/10"
                style={{
                  backgroundColor: active ? "var(--accent-soft)" : undefined,
                  color: active ? "var(--accent)" : "var(--text-primary)",
                  fontWeight: active ? 600 : 500,
                }}
              >
                <span className="truncate min-w-0 flex-1">{opt.label}</span>
                <span className="inline-flex items-center gap-1.5 shrink-0">
                  {opt.meta && (
                    <span
                      className="text-[11px] font-mono"
                      style={{ color: opt.metaColor ?? "var(--text-tertiary)" }}
                    >
                      {opt.meta}
                    </span>
                  )}
                  {active && <Check className="w-3.5 h-3.5" style={{ color: "var(--accent)" }} />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
};
