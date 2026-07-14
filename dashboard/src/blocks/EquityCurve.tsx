import { useState } from "react";
import { Area, AreaChart, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { DrawdownPoint, DrawdownStats, EquityPoint } from "../../core/stats.js";
import { formatMoney } from "../format.js";

export interface EquityCurveProps {
  equityCurve: EquityPoint[];
  drawdown: DrawdownStats;
  tradeCount: number;
}

const TOOLTIP_STYLE = { background: "var(--panel)", border: "1px solid var(--panel-border)" };
const AXIS_TICK_STYLE = { fill: "var(--text-dim)", fontSize: 11 };

export type EquityRange = "1M" | "3M" | "All";
export const EQUITY_RANGES: EquityRange[] = ["1M", "3M", "All"];

function windowStart(latest: Date, range: EquityRange): Date | null {
  if (range === "All") return null;
  const months = range === "1M" ? 1 : 3;
  const targetMonth = latest.getMonth() - months;
  const daysInTargetMonth = new Date(latest.getFullYear(), targetMonth + 1, 0).getDate();
  const day = Math.min(latest.getDate(), daysInTargetMonth);
  return new Date(latest.getFullYear(), targetMonth, day);
}

/** Trailing-window filter shared by the balance and drawdown series so both stay aligned to the same cutoff. */
export function windowByRange(
  equityCurve: EquityPoint[],
  drawdownSeries: DrawdownPoint[],
  range: EquityRange,
): { equity: EquityPoint[]; drawdown: DrawdownPoint[] } {
  if (equityCurve.length === 0) return { equity: [], drawdown: drawdownSeries };
  const latest = new Date(equityCurve[equityCurve.length - 1]!.time);
  const cutoff = windowStart(latest, range);
  if (!cutoff) return { equity: equityCurve, drawdown: drawdownSeries };
  return {
    equity: equityCurve.filter((p) => new Date(p.time) >= cutoff),
    drawdown: drawdownSeries.filter((p) => new Date(p.time) >= cutoff),
  };
}

export type EquityView = "equity" | "drawdown";

export function EquityCurve({ equityCurve, drawdown, tradeCount }: EquityCurveProps) {
  const [range, setRange] = useState<EquityRange>("All");
  const [view, setView] = useState<EquityView>("equity");

  if (equityCurve.length === 0) {
    return (
      <div className="panel">
        <h2>Equity Curve</h2>
        <div className="empty-state" data-testid="equity-curve-empty">
          No balance history yet.
        </div>
      </div>
    );
  }

  const { equity: visibleEquity, drawdown: visibleDrawdown } = windowByRange(equityCurve, drawdown.series, range);
  const showDrawdown = view === "drawdown";

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <h2>{showDrawdown ? "Drawdown" : "Equity Curve"}</h2>
          <div className="panel-subtitle">Account balance over {tradeCount} trades</div>
        </div>
        <div className="equity-curve-toggles">
          <div className="pill-group" data-testid="equity-view-toggle">
            <button
              type="button"
              className={`pill${!showDrawdown ? " active" : ""}`}
              onClick={() => setView("equity")}
              data-testid="equity-view-equity"
            >
              Equity
            </button>
            <button
              type="button"
              className={`pill${showDrawdown ? " active" : ""}`}
              onClick={() => setView("drawdown")}
              data-testid="equity-view-drawdown"
            >
              Drawdown
            </button>
          </div>
          <div className="pill-group" data-testid="equity-range-toggle">
            {EQUITY_RANGES.map((r) => (
              <button
                key={r}
                type="button"
                className={`pill${range === r ? " active" : ""}`}
                onClick={() => setRange(r)}
                data-testid={`equity-range-${r}`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      </div>
      {showDrawdown ? (
        <div style={{ width: "100%", height: 220 }} data-testid="drawdown-chart">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={visibleDrawdown}>
              <XAxis dataKey="time" hide />
              <YAxis reversed domain={[0, "auto"]} tick={AXIS_TICK_STYLE} width={70} />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                labelStyle={{ color: "var(--text-dim)" }}
                formatter={(value: number) => [`-$${value.toFixed(2)}`, "Drawdown"]}
              />
              <Area
                type="monotone"
                dataKey="drawdown"
                stroke="var(--red)"
                fill="var(--red)"
                fillOpacity={0.25}
                strokeWidth={1.5}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div style={{ width: "100%", height: 220 }} data-testid="equity-curve">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={visibleEquity}>
              <defs>
                <linearGradient id="equityGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--accent-gradient-start)" />
                  <stop offset="100%" stopColor="var(--accent-gradient-end)" />
                </linearGradient>
              </defs>
              <XAxis dataKey="time" hide />
              <YAxis domain={["auto", "auto"]} tick={AXIS_TICK_STYLE} width={70} />
              <Tooltip
                contentStyle={TOOLTIP_STYLE}
                labelStyle={{ color: "var(--text-dim)" }}
                formatter={(value: number) => [formatMoney(value, { showPlus: false }), "Balance"]}
              />
              <Area
                type="monotone"
                dataKey="balance"
                stroke="var(--accent)"
                fill="url(#equityGradient)"
                dot={false}
                strokeWidth={2}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
