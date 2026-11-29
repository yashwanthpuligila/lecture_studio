import React, { useState } from 'react';

/** Small text-input dialog (Electron has no window.prompt). */
export const PromptDialog: React.FC<{
  title: string;
  label: string;
  initial: string;
  confirmLabel?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}> = ({ title, label, initial, confirmLabel = 'OK', onSubmit, onCancel }) => {
  const [value, setValue] = useState(initial);
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center" onKeyDown={(e) => e.stopPropagation()}>
      <form
        className="panel w-96 p-5 space-y-4 shadow-2xl"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onSubmit(value.trim());
        }}
      >
        <h2 className="text-sm font-semibold text-white">{title}</h2>
        <label className="block">
          <span className="field-label">{label}</span>
          <input autoFocus className="input" value={value} maxLength={120} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onCancel()} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={!value.trim()}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </div>
  );
};
