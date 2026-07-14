import { Kpis } from "../../core/stats.js";
import { formatMoney, formatProfitFactor, moneyClass } from "../format.js";

export interface KpiRowProps {
  kpis: Kpis;
}

export function KpiRow({ kpis }: KpiRowProps) {
  const tiles: Array<{ label: string; value: string; className?: string }> = [
    { label: "Net P&L", value: formatMoney(kpis.netPnl, { showPlus: false }), className: moneyClass(kpis.netPnl) },
    { label: "Profit factor", value: formatProfitFactor(kpis.profitFactor) },
    {
      label: "Expectancy",
      value: formatMoney(kpis.expectancy, { showPlus: false }),
      className: moneyClass(kpis.expectancy),
    },
    { label: "Trade count", value: String(kpis.tradeCount) },
    { label: "Total fees", value: formatMoney(kpis.totalFees, { showPlus: false }) },
  ];

  return (
    <div className="kpi-row" data-testid="kpi-row">
      {tiles.map((tile) => (
        <div className="kpi-tile" key={tile.label}>
          <div className="label">{tile.label}</div>
          <div className={tile.className ?? "value"}>{tile.value}</div>
        </div>
      ))}
    </div>
  );
}
