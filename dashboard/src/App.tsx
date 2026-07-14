import { useCallback, useEffect, useState } from "react";
import "./styles.css";
import { KpiRow } from "./blocks/KpiRow.js";
import { EquityCurve } from "./blocks/EquityCurve.js";
import { PnlCalendar } from "./blocks/PnlCalendar.js";
import { DayWins } from "./blocks/DayWins.js";
import { Breakdowns } from "./blocks/Breakdowns.js";
import { TradesTable } from "./blocks/TradesTable.js";
import { WinLossStats } from "./blocks/WinLossStats.js";
import { RefreshButton } from "./blocks/RefreshButton.js";
import { ThemeToggle } from "./blocks/ThemeToggle.js";
import { SummaryResponse } from "./types.js";

export function App() {
  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchSummary = useCallback(async () => {
    try {
      const res = await fetch("/api/summary");
      if (!res.ok) throw new Error(`request failed: ${res.status}`);
      const body = (await res.json()) as SummaryResponse;
      setSummary(body);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "failed to load summary");
    }
  }, []);

  useEffect(() => {
    void fetchSummary();
  }, [fetchSummary]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>Paper Trading Analytics</h1>
        <div className="app-header-right">
          <ThemeToggle />
          {summary?.resetDetected && (
            <span className="reset-notice">Account reset detected — prior data archived.</span>
          )}
          <RefreshButton onRefreshed={() => void fetchSummary()} />
        </div>
      </header>

      <div className="app-body">
        {error && <div className="empty-state">{error}</div>}

        {!summary && !error && <div className="empty-state">Loading...</div>}

        {summary && (
          <>
            <KpiRow kpis={summary.stats.kpis} />
            <div className="score-equity-layout">
              <WinLossStats kpis={summary.stats.kpis} />
              <EquityCurve
                equityCurve={summary.stats.equityCurve}
                drawdown={summary.stats.drawdown}
                tradeCount={summary.stats.kpis.tradeCount}
              />
            </div>
            <PnlCalendar dailyPnl={summary.stats.dailyPnl} closedTrades={summary.closedTrades} />
            <DayWins
              dayWins={summary.stats.dayWins}
              weekdayStats={summary.stats.weekdayStats}
              sessionStats={summary.stats.sessionStats}
            />
            <Breakdowns bySymbol={summary.stats.bySymbol} byDirection={summary.stats.byDirection} />
            <TradesTable trades={summary.closedTrades} />
          </>
        )}
      </div>
    </div>
  );
}
