import React, { useEffect, useState } from 'react';
import { useEditor } from '../EditorContext';

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  disabled?: boolean;
  /** Value restored by double-clicking the label. */
  resetTo?: number;
}

/** Range input whose whole drag is a single undo step. */
export const Slider: React.FC<SliderProps> = ({ label, value, min, max, step = 0.01, format, onChange, disabled, resetTo }) => {
  const { beginGesture, endGesture } = useEditor();
  return (
    <div className={disabled ? 'opacity-40 pointer-events-none' : ''}>
      <div className="flex items-center justify-between mb-1">
        <span
          className="text-[11px] text-muted select-none"
          onDoubleClick={() => resetTo !== undefined && onChange(resetTo)}
          title={resetTo !== undefined ? 'Double-click to reset' : undefined}
        >
          {label}
        </span>
        <span className="text-[11px] font-mono-numbers text-gray-300">{format ? format(value) : value.toFixed(2)}</span>
      </div>
      <input
        type="range"
        className="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={beginGesture}
        onPointerUp={endGesture}
        onKeyDown={(e) => e.stopPropagation()}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </div>
  );
};

/** Numeric field that commits on blur or Enter. */
export const NumberField: React.FC<{
  label: string;
  value: number;
  onCommit: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
}> = ({ label, value, onCommit, min = -Infinity, max = Infinity, step = 0.1, suffix }) => {
  const [text, setText] = useState(String(round(value)));
  useEffect(() => setText(String(round(value))), [value]);
  const commit = () => {
    const v = parseFloat(text);
    if (Number.isFinite(v)) onCommit(Math.min(max, Math.max(min, v)));
    else setText(String(round(value)));
  };
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      <div className="relative">
        <input
          className="input pr-7 font-mono-numbers"
          value={text}
          inputMode="decimal"
          step={step}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
        {suffix && <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-muted">{suffix}</span>}
      </div>
    </label>
  );
};

const round = (v: number) => Math.round(v * 1000) / 1000;

export const ColorField: React.FC<{ label: string; value: string; onChange: (v: string) => void }> = ({ label, value, onChange }) => {
  const { beginGesture, endGesture } = useEditor();
  return (
    <label className="flex items-center justify-between gap-2">
      <span className="text-[11px] text-muted">{label}</span>
      <span className="flex items-center gap-2">
        <span className="text-[10px] font-mono-numbers text-gray-400">{value.toUpperCase()}</span>
        <input
          type="color"
          value={value}
          onFocus={beginGesture}
          onBlur={endGesture}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="w-7 h-7 rounded-md border border-ink-600 bg-transparent cursor-pointer"
        />
      </span>
    </label>
  );
};

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value as T)} onKeyDown={(e) => e.stopPropagation()}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export const Toggle: React.FC<{ label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }> = ({ label, checked, onChange, hint }) => (
  <label className="flex items-center justify-between gap-3 cursor-pointer select-none" title={hint}>
    <span className="text-[11px] text-gray-300">{label}</span>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative w-8 h-4.5 rounded-full transition-colors ${checked ? 'bg-blue-600' : 'bg-ink-600'}`}
    >
      <span className={`absolute top-0.5 left-0.5 w-3.5 h-3.5 rounded-full bg-white transition-transform ${checked ? 'translate-x-3.5' : ''}`} />
    </button>
  </label>
);

export const Section: React.FC<{ title: string; children: React.ReactNode; right?: React.ReactNode }> = ({ title, children, right }) => (
  <section className="border-b border-ink-600 px-3 py-3 space-y-3">
    <div className="flex items-center justify-between">
      <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted">{title}</h4>
      {right}
    </div>
    {children}
  </section>
);

export const EmptyState: React.FC<{ icon: React.ReactNode; title: string; children?: React.ReactNode }> = ({ icon, title, children }) => (
  <div className="flex flex-col items-center justify-center text-center gap-2 p-6 text-muted">
    <div className="w-10 h-10 rounded-xl bg-ink-700 flex items-center justify-center text-gray-400">{icon}</div>
    <p className="text-xs font-medium text-gray-300">{title}</p>
    {children && <div className="text-[11px] leading-relaxed max-w-xs">{children}</div>}
  </div>
);

/** Thin determinate/indeterminate progress bar. */
export const ProgressBar: React.FC<{ value: number }> = ({ value }) => (
  <div className="h-1.5 w-full rounded-full bg-ink-950 overflow-hidden">
    {value < 0 ? (
      <div className="h-full w-1/3 bg-blue-600 rounded-full animate-pulse" />
    ) : (
      <div className="h-full bg-blue-600 rounded-full transition-[width] duration-300" style={{ width: `${Math.round(value * 100)}%` }} />
    )}
  </div>
);
