import { useCallback, useEffect, useRef, useState } from "react";

export interface RefreshButtonProps {
  onRefreshed: () => void;
}

type RefreshStatus =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; files: string[] }
  | { status: "error"; kind: "session-expired" | "ui-changed" | "transient"; message: string; step?: string };

const POLL_INTERVAL_MS = 1500;
const SUCCESS_DISPLAY_MS = 2000;

async function postRefresh(): Promise<RefreshStatus> {
  const res = await fetch("/api/refresh", { method: "POST" });
  return (await res.json()) as RefreshStatus;
}

async function getRefreshStatus(): Promise<RefreshStatus> {
  const res = await fetch("/api/refresh/status");
  return (await res.json()) as RefreshStatus;
}

export function RefreshButton({ onRefreshed }: RefreshButtonProps) {
  const [status, setStatus] = useState<RefreshStatus>({ status: "idle" });
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const handleTerminal = useCallback(
    (next: RefreshStatus) => {
      stopPolling();
      setStatus(next);
      if (next.status === "done") {
        onRefreshed();
        setTimeout(() => setStatus({ status: "idle" }), SUCCESS_DISPLAY_MS);
      }
    },
    [onRefreshed, stopPolling],
  );

  const startPolling = useCallback(() => {
    stopPolling();
    pollRef.current = setInterval(() => {
      void getRefreshStatus().then((next) => {
        if (next.status === "done" || next.status === "error") {
          handleTerminal(next);
        } else {
          setStatus(next);
        }
      });
    }, POLL_INTERVAL_MS);
  }, [handleTerminal, stopPolling]);

  const handleClick = useCallback(async () => {
    if (status.status === "running") return;
    const initial = await postRefresh();
    if (initial.status === "done" || initial.status === "error") {
      handleTerminal(initial);
    } else {
      setStatus(initial);
      startPolling();
    }
  }, [status.status, handleTerminal, startPolling]);

  const disabled = status.status === "running";

  let label = "Refresh";
  if (status.status === "running") label = "Refreshing…";
  else if (status.status === "done") label = "Success";

  return (
    <div className="refresh-button">
      <button
        type="button"
        className="btn btn-primary"
        data-testid="refresh-button"
        disabled={disabled}
        onClick={() => void handleClick()}
      >
        {label}
      </button>
      {status.status === "error" && status.kind === "session-expired" && (
        <div className="refresh-error refresh-error-session" data-testid="refresh-error-session-expired">
          Re-login needed — run <code>npm run setup</code>
        </div>
      )}
      {status.status === "error" && status.kind !== "session-expired" && (
        <div className="refresh-error" data-testid="refresh-error">
          {status.message}
        </div>
      )}
    </div>
  );
}
