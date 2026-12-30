import React, { useEffect } from "react";
import type { ConfirmOptions } from "../types";

interface ConfirmModalProps {
  options: ConfirmOptions | null;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({ options, onConfirm, onCancel }) => {
  useEffect(() => {
    if (!options) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [options, onCancel]);

  if (!options) return null;

  const isDanger = options.severity === "danger";
  const isWarn = options.severity === "warn";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        className={`panel w-full max-w-md shadow-2xl overflow-hidden ${
          isDanger ? "border-red-900/80" : "border-line-strong"
        }`}
      >
        <div className="px-5 pt-5 pb-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-sm font-semibold text-zinc-100">{options.title}</h2>
            {(isDanger || isWarn) && (
              <span
                className={`text-[11px] shrink-0 ${
                  isDanger ? "text-red-400" : "text-zinc-400"
                }`}
              >
                {isDanger ? "Опасно" : "Внимание"}
              </span>
            )}
          </div>

          <p className="text-xs text-zinc-300 leading-relaxed">{options.summary}</p>

          {options.effects && options.effects.length > 0 && (
            <div className="panel-inner p-3 space-y-1.5">
              <div className="text-[11px] font-medium text-zinc-500">Что произойдёт:</div>
              <ul className="space-y-1 text-xs text-zinc-300">
                {options.effects.map((item, idx) => (
                  <li key={idx}>— {item}</li>
                ))}
              </ul>
            </div>
          )}

          {options.detail && (
            <pre className="panel-inner px-3 py-2 font-mono text-[11px] text-zinc-400 whitespace-pre-wrap break-all">
              {options.detail}
            </pre>
          )}
        </div>

        <div className="px-5 py-3 border-t border-line bg-bg flex items-center justify-end gap-2">
          <button onClick={onCancel} className="btn">
            Отмена
          </button>
          <button
            onClick={onConfirm}
            className={isDanger ? "btn-danger !border-red-800 !bg-red-950/60 !text-red-100 hover:!bg-red-900/70" : "btn-primary"}
            autoFocus
          >
            {options.confirmLabel || "Продолжить"}
          </button>
        </div>
      </div>
    </div>
  );
};
