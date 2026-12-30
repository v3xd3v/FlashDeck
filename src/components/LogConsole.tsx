import React, { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Copy, Download, Square, Trash2 } from "lucide-react";
import type { JobInfo, LogEntry } from "../types";

interface LogConsoleProps {
  logs: LogEntry[];
  activeJob: JobInfo | null;
  progress: number | null;
  onClear: () => void;
  onCancel: () => void;
}

const LEVEL_COLORS: Record<LogEntry["level"], string> = {
  info: "text-zinc-300",
  stderr: "text-zinc-500",
  cmd: "text-zinc-100 font-medium",
  warn: "text-zinc-300",
  error: "text-red-400",
  success: "text-zinc-100",
};

export const LogConsole: React.FC<LogConsoleProps> = ({
  logs,
  activeJob,
  progress,
  onClear,
  onCancel,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [height, setHeight] = useState(160);
  const [elapsed, setElapsed] = useState(0);
  const bottomRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);

  useEffect(() => {
    if (expanded) bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [logs, expanded]);

  useEffect(() => {
    if (!activeJob) {
      setElapsed(0);
      return;
    }
    const tick = () => setElapsed(Math.max(0, (Date.now() - activeJob.started_at * 1000) / 1000));
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [activeJob?.id]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const delta = dragRef.current.startY - e.clientY;
      const next = Math.min(440, Math.max(88, dragRef.current.startH + delta));
      setHeight(next);
      if (!expanded) setExpanded(true);
    };
    const onUp = () => {
      if (dragRef.current) {
        dragRef.current = null;
        document.body.style.cursor = "";
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [expanded]);

  const rawText = logs
    .map((l) => `[${new Date(l.ts * 1000).toLocaleTimeString()}] ${l.text}`)
    .join("\n");

  const handleCopy = async () => {
    await navigator.clipboard.writeText(rawText);
  };

  const handleSave = async () => {
    if (window.flashdeck?.saveLog) {
      await window.flashdeck.saveLog(rawText);
    } else {
      const blob = new Blob([rawText], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "flashdeck.log";
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="border-t border-line bg-bg-subtle flex flex-col shrink-0">
      {/* Resize edge */}
      <div
        onMouseDown={(e) => {
          dragRef.current = { startY: e.clientY, startH: height };
          document.body.style.cursor = "ns-resize";
        }}
        className="h-1 w-full cursor-ns-resize hover:bg-zinc-700/70 transition"
        title="Потяни для изменения высоты"
      />

      {/* Header */}
      <div className="flex items-center justify-between px-4 py-1.5 border-b border-line select-none">
        <button
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 text-xs text-zinc-400 hover:text-zinc-200 transition"
        >
          <span>Лог</span>
          <span className="text-[11px] text-zinc-600 tabular-nums">{logs.length}</span>
          {activeJob && (
            <span className="ml-2 text-[11px] text-zinc-200 tabular-nums">
              {activeJob.title} · {elapsed.toFixed(1)}s
            </span>
          )}
        </button>

        <div className="flex items-center gap-1">
          {progress !== null && activeJob && (
            <span className="mr-2 font-mono text-[11px] text-zinc-400 tabular-nums">
              {progress.toFixed(0)}%
            </span>
          )}
          {activeJob && (
            <button onClick={onCancel} className="btn-danger !py-1 !px-2 text-[11px] mr-1">
              <Square className="w-2.5 h-2.5 fill-current" />
              Стоп
            </button>
          )}
          <button
            onClick={() => setExpanded((v) => !v)}
            className="btn-subtle !p-1"
            title={expanded ? "Свернуть" : "Развернуть"}
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <button onClick={handleCopy} className="btn-subtle !p-1" title="Копировать">
            <Copy className="w-3.5 h-3.5" />
          </button>
          <button onClick={handleSave} className="btn-subtle !p-1" title="Сохранить в файл">
            <Download className="w-3.5 h-3.5" />
          </button>
          <button onClick={onClear} className="btn-subtle !p-1" title="Очистить">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Thin progress line */}
      {(activeJob || progress !== null) && (
        <div className="h-[1px] w-full bg-bg overflow-hidden">
          <div
            className={`h-full bg-zinc-200 transition-all duration-150 ${
              activeJob && progress === null ? "w-1/4 animate-pulse" : ""
            }`}
            style={
              progress !== null
                ? { width: `${Math.min(100, Math.max(0, progress))}%` }
                : undefined
            }
          />
        </div>
      )}

      {/* Output */}
      {expanded && (
        <div
          className="overflow-y-auto px-4 py-2 font-mono text-[11.5px] leading-relaxed bg-bg"
          style={{ height: `${height}px` }}
        >
          {logs.length === 0 ? (
            <div className="text-zinc-600 select-none">Вывод появится здесь.</div>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} className="flex gap-3 whitespace-pre-wrap break-all">
                <span className="text-zinc-600 shrink-0 select-none tabular-nums">
                  {new Date(entry.ts * 1000).toLocaleTimeString()}
                </span>
                <span className={LEVEL_COLORS[entry.level]}>{entry.text}</span>
              </div>
            ))
          )}
          <div ref={bottomRef} />
        </div>
      )}
    </div>
  );
};
