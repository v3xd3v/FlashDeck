import React, { useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, RefreshCw, X } from "lucide-react";
import type { UdevStatus } from "../types";

interface UdevBannerProps {
  status: UdevStatus | null;
  onRecheck: () => void;
  onDismiss: () => void;
  onToast: (msg: string, kind?: "info" | "error" | "success") => void;
}

export const UdevBanner: React.FC<UdevBannerProps> = ({
  status,
  onRecheck,
  onDismiss,
  onToast,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [copiedRule, setCopiedRule] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  if (!status || !status.supported || !status.needs_fix) return null;

  const isError = status.severity === "error";

  const copyText = async (text: string, which: "rule" | "cmd") => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === "rule") {
        setCopiedRule(true);
        setTimeout(() => setCopiedRule(false), 1800);
        onToast(`Правило ${status.rule_filename} скопировано.`);
      } else {
        setCopiedCmd(true);
        setTimeout(() => setCopiedCmd(false), 1800);
        onToast("Команда установки скопирована.");
      }
    } catch {
      onToast("Не удалось скопировать.", "error");
    }
  };

  return (
    <div
      className={`panel mb-5 overflow-hidden ${isError ? "border-red-900/70" : "border-line-strong"}`}
    >
      <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-zinc-200">{status.summary}</div>
          {status.issues[0] && (
            <div className="text-[11px] text-zinc-500 mt-0.5 truncate">{status.issues[0]}</div>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button onClick={() => copyText(status.rule_text, "rule")} className="btn-primary !py-1 !px-2.5 text-[11px]">
            {copiedRule ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            {copiedRule ? "Скопировано" : "Копировать правило"}
          </button>
          <button onClick={() => copyText(status.install_cmd, "cmd")} className="btn !py-1 !px-2.5 text-[11px]">
            {copiedCmd ? <Check className="w-3 h-3" /> : null}
            {copiedCmd ? "Скопировано" : "Команда установки"}
          </button>
          <button
            onClick={() => setExpanded((v) => !v)}
            className="btn-subtle !p-1"
            title={expanded ? "Скрыть" : "Показать правило"}
          >
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          <button onClick={onRecheck} className="btn-subtle !p-1" title="Перепроверить">
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button onClick={onDismiss} className="btn-subtle !p-1" title="Скрыть">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-line bg-bg px-4 py-3 space-y-2">
          {status.issues.length > 0 && (
            <ul className="space-y-0.5 text-[11px] text-zinc-400">
              {status.issues.map((issue, idx) => (
                <li key={idx}>— {issue}</li>
              ))}
            </ul>
          )}
          <div className="label-muted">/etc/udev/rules.d/{status.rule_filename}</div>
          <pre className="rounded-md border border-line bg-bg-subtle p-2.5 font-mono text-[10.5px] leading-relaxed text-zinc-400 overflow-x-auto">
            {status.rule_text}
          </pre>
        </div>
      )}
    </div>
  );
};
