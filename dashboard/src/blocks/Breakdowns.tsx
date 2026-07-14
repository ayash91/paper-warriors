import { DirectionBreakdown, SymbolBreakdown } from "../../core/stats.js";
import { displaySymbol, formatMoney, moneyClass } from "../format.js";

export interface BreakdownsProps {
  bySymbol: SymbolBreakdown[];
  byDirection: DirectionBreakdown[];
}

function SymbolBreakdownTable({ data }: { data: SymbolBreakdown[] }) {
  if (data.length === 0) {
    return <div className="empty-state">No trades yet.</div>;
  }

  return (
    <div className="table-scroll">
      <table className="trades-table" data-testid="breakdown-by-symbol">
        <thead>
          <tr>
            <th>Symbol</th>
            <th className="numeric">Trades</th>
            <th className="numeric">Net P&amp;L</th>
            <th className="numeric">Win Rate</th>
          </tr>
        </thead>
        <tbody>
          {data.map((s) => (
            <tr key={s.symbol}>
              <td>{displaySymbol(s.symbol)}</td>
              <td className="numeric">{s.count}</td>
              <td className={`numeric ${moneyClass(s.netPnl)}`}>{formatMoney(s.netPnl)}</td>
              <td className="numeric">{(s.winRate * 100).toFixed(0)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const DIRECTION_ACCENT: Record<string, string> = {
  long: "var(--green)",
  short: "var(--accent)",
};

function DirectionCards({ data }: { data: DirectionBreakdown[] }) {
  if (data.length === 0) {
    return <div className="empty-state">No trades yet.</div>;
  }

  return (
    <div className="direction-cards" data-testid="breakdown-by-direction">
      {data.map((d) => {
        const accent = DIRECTION_ACCENT[d.direction] ?? "var(--accent)";
        return (
          <div className={`direction-card direction-card-${d.direction}`} key={d.direction}>
            <div className="direction-card-label" style={{ color: accent }}>
              {d.direction}
            </div>
            <div className="direction-card-count">{d.count}</div>
            <div className="breakdown-bar-track">
              <div
                className="breakdown-bar"
                style={{ width: `${(d.winRate * 100).toFixed(0)}%`, background: accent }}
              />
            </div>
            <div className="direction-card-substats">
              <span>
                <span className="substat-label">Win Rate: </span>
                <span className="substat-value">{(d.winRate * 100).toFixed(0)}%</span>
              </span>
              <span className={moneyClass(d.netPnl)}>
                <span className="substat-label">Profit: </span>
                <span className="substat-value">{formatMoney(d.netPnl)}</span>
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Breakdowns({ bySymbol, byDirection }: BreakdownsProps) {
  return (
    <div className="breakdowns-layout">
      <div className="panel panel-flush">
        <div className="panel-strip-header">
          <h2>Symbol Breakdown</h2>
        </div>
        <div className="panel-strip-body">
          <SymbolBreakdownTable data={bySymbol} />
        </div>
      </div>
      <div className="panel panel-flush">
        <div className="panel-strip-header">
          <h2>Direction Breakdown</h2>
        </div>
        <div className="panel-strip-body">
          <DirectionCards data={byDirection} />
        </div>
      </div>
    </div>
  );
}
