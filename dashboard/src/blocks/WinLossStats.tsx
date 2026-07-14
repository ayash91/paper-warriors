import { Cell, Pie, PieChart } from "recharts";
import { Kpis } from "../../core/stats.js";
import { formatMoneyCompact } from "../format.js";

export interface WinLossStatsProps {
  kpis: Kpis;
}

interface Segment {
  key: "win" | "breakEven" | "loss";
  label: string;
  value: number;
  color: string;
}

export function WinLossStats({ kpis }: WinLossStatsProps) {
  const allSegments: Segment[] = [
    { key: "win", label: "Wins", value: kpis.winCount, color: "var(--green)" },
    { key: "breakEven", label: "Break-even", value: kpis.breakEvenCount, color: "var(--blue)" },
    { key: "loss", label: "Losses", value: kpis.lossCount, color: "var(--red)" },
  ];
  const segments = allSegments.filter((s) => s.value > 0);
  const isEmpty = kpis.tradeCount === 0;
  const hasClassifiedTrades = kpis.winCount + kpis.lossCount > 0;
  const pieData = isEmpty ? [{ key: "empty", value: 1 }] : segments;

  const avgLossLoss = kpis.avgLoss;
  const avgWinLossRatio = avgLossLoss === 0 ? "—" : (kpis.avgWin / avgLossLoss).toFixed(2);
  const totalAvg = kpis.avgWin + avgLossLoss;
  const winBarWidth = totalAvg === 0 ? 50 : (kpis.avgWin / totalAvg) * 100;

  return (
    <div className="winloss-stack" data-testid="winloss-stats">
      <div className="panel winloss-card" data-testid="winloss-trade-win-pct">
        <div className="winloss-section">
          <div className="winloss-section-left">
            <div className="winloss-label">Trade win %</div>
            <div className="winloss-big">
              {hasClassifiedTrades ? `${(kpis.winRate * 100).toFixed(2)}%` : "—"}
            </div>
          </div>
          <div className="winloss-donut-wrap">
            <PieChart width={150} height={80}>
              <Pie
                data={pieData}
                dataKey="value"
                startAngle={180}
                endAngle={0}
                cx="50%"
                cy="100%"
                innerRadius={52}
                outerRadius={64}
                paddingAngle={isEmpty ? 0 : 3}
                cornerRadius={4}
                isAnimationActive={false}
                stroke="none"
              >
                {isEmpty ? (
                  <Cell fill="var(--panel-border-strong)" />
                ) : (
                  segments.map((s) => <Cell key={s.key} fill={s.color} />)
                )}
              </Pie>
            </PieChart>
            <div className="winloss-count-badges" data-testid="winloss-count-badges">
              <span className="winloss-count-badge winloss-count-win">{kpis.winCount}</span>
              {kpis.breakEvenCount > 0 && (
                <span className="winloss-count-badge winloss-count-breakeven">{kpis.breakEvenCount}</span>
              )}
              <span className="winloss-count-badge winloss-count-loss">{kpis.lossCount}</span>
            </div>
          </div>
        </div>
      </div>
      <div className="panel winloss-card" data-testid="winloss-avg-win-loss">
        <div className="winloss-section">
          <div className="winloss-section-left">
            <div className="winloss-label">Avg win/loss trade</div>
            <div className="winloss-big">{avgWinLossRatio}</div>
          </div>
          <div className="winloss-bar-wrap">
            <div className="winloss-bar-track">
              <div className="winloss-bar-win" style={{ flex: winBarWidth }} />
              <div className="winloss-bar-loss" style={{ flex: 100 - winBarWidth }} />
            </div>
            <div className="winloss-bar-labels">
              <span className="value positive">{formatMoneyCompact(kpis.avgWin)}</span>
              <span className="value negative">-{formatMoneyCompact(avgLossLoss)}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
