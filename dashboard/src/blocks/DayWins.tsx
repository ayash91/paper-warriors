import { DayWinStats, SessionStats, WeekdayStats } from "../../core/stats.js";
import { formatMoney } from "../format.js";

export interface DayWinsProps {
  dayWins: DayWinStats;
  weekdayStats: WeekdayStats[];
  sessionStats: SessionStats[];
}

const RING_RADIUS = 40;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RING_GAP = 3;

function ringSegments(dayWins: DayWinStats) {
  const total = dayWins.greenDays + dayWins.breakEvenDays + dayWins.redDays;
  let cumulative = 0;
  return (
    [
      ["green", dayWins.greenDays, "var(--green)"],
      ["breakEven", dayWins.breakEvenDays, "var(--blue)"],
      ["red", dayWins.redDays, "var(--red)"],
    ] as const
  ).map(([key, count, color]) => {
    const raw = total === 0 ? 0 : (count / total) * RING_CIRCUMFERENCE;
    const dash = Math.max(raw - RING_GAP, 0);
    const offset = -(cumulative + RING_GAP / 2);
    cumulative += raw;
    return { key, count, color, dash, offset };
  });
}

function pnlClass(n: number): "pos" | "neg" | "zero" {
  if (n > 0) return "pos";
  if (n < 0) return "neg";
  return "zero";
}

function WinDaysCard({ dayWins }: { dayWins: DayWinStats }) {
  const total = dayWins.greenDays + dayWins.breakEvenDays + dayWins.redDays;
  const segments = ringSegments(dayWins);

  return (
    <div className="panel windays-card" data-testid="windays-card">
      <div className="label">Win days %</div>
      <div className="windays-body">
        <div className="windays-big">{total === 0 ? "—" : `${(dayWins.winDayPct * 100).toFixed(0)}%`}</div>
        <div className="windays-ring-wrap">
          <svg width="96" height="96" viewBox="0 0 96 96">
            {total === 0 ? (
              <circle cx="48" cy="48" r={RING_RADIUS} stroke="var(--surface-track)" strokeWidth="10" fill="none" />
            ) : (
              <g transform="rotate(-90 48 48)" strokeWidth="10" fill="none" strokeLinecap="butt">
                {segments.map((s) => (
                  <circle
                    key={s.key}
                    cx="48"
                    cy="48"
                    r={RING_RADIUS}
                    stroke={s.color}
                    strokeDasharray={`${s.dash} ${RING_CIRCUMFERENCE - s.dash}`}
                    strokeDashoffset={s.offset}
                  />
                ))}
              </g>
            )}
          </svg>
          <div className="windays-badges">
            <span className="winloss-count-badge winloss-count-win">{dayWins.greenDays}</span>
            {dayWins.breakEvenDays > 0 && (
              <span className="winloss-count-badge winloss-count-breakeven">{dayWins.breakEvenDays}</span>
            )}
            <span className="winloss-count-badge winloss-count-loss">{dayWins.redDays}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function SessionsCard({ sessionStats }: { sessionStats: SessionStats[] }) {
  const maxCount = Math.max(...sessionStats.map((s) => s.tradeCount), 1);
  return (
    <div className="panel sessions-card" data-testid="sessions-card">
      <div className="label">Sessions</div>
      <div className="sessions-body">
        {sessionStats.map((s) => {
          const cls = pnlClass(s.netPnl);
          return (
            <div className="sess-row" key={s.session}>
              <div className="sess-head">
                <span className="sess-name">{s.session}</span>
                <span className="sess-val">
                  {s.tradeCount} · <span className={`pnl ${cls}`}>{formatMoney(s.netPnl, { decimals: 0 })}</span>
                </span>
              </div>
              <div className="sess-track">
                <div className={`sess-fill ${cls}`} style={{ width: `${(s.tradeCount / maxCount) * 100}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BestWorstDayCard({ weekdayStats }: { weekdayStats: WeekdayStats[] }) {
  const traded = weekdayStats.filter((w) => w.tradeCount > 0);
  const fullWeekdayName: Record<WeekdayStats["weekday"], string> = {
    Mon: "Monday",
    Tue: "Tuesday",
    Wed: "Wednesday",
    Thu: "Thursday",
    Fri: "Friday",
    Sat: "Saturday",
    Sun: "Sunday",
  };

  let rows: WeekdayStats[];
  if (traded.length === 0) rows = [];
  else if (traded.length === 1) rows = traded;
  else {
    const best = traded.reduce((a, b) => (b.netPnl > a.netPnl ? b : a));
    const worst = traded.reduce((a, b) => (b.netPnl < a.netPnl ? b : a));
    rows = [best, worst];
  }
  const maxAbs = Math.max(...rows.map((r) => Math.abs(r.netPnl)), 1);

  return (
    <div className="panel bestworst-card" data-testid="bestworst-card">
      <div className="label">Best vs worst day</div>
      <div className="bestworst-body">
        {rows.length === 0 && <div className="empty-state">—</div>}
        {rows.map((r) => {
          const cls = pnlClass(r.netPnl);
          return (
            <div className="bw-row" key={r.weekday}>
              <div className="bw-head">
                <span className="bw-day">{fullWeekdayName[r.weekday]}</span>
                <span className={`bw-amt ${cls}`}>{formatMoney(r.netPnl, { decimals: 0 })}</span>
              </div>
              <div className="bw-track">
                <div className={`bw-fill ${cls}`} style={{ width: `${(Math.abs(r.netPnl) / maxAbs) * 100}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WeekdayChartCard({ weekdayStats }: { weekdayStats: WeekdayStats[] }) {
  const maxCount = Math.max(...weekdayStats.map((w) => w.tradeCount), 1);
  const yTicks = [4, 3, 2, 1, 0].map((i) => Math.round((maxCount * i) / 4));

  return (
    <div className="panel weekday-card" data-testid="weekday-chart">
      <div className="head">Trades by weekday</div>
      <div className="sub">
        Bar height = trade count · segments = individual trades (first at bottom), sized by P&amp;L share, colored
        win/loss
      </div>
      <div className="chart">
        <div className="yaxis">
          {yTicks.map((t, i) => (
            <span key={i}>{t}</span>
          ))}
        </div>
        <div className="bars-area">
          <div className="gridline" style={{ top: "0" }} />
          <div className="gridline" style={{ top: "calc(25% - 4.5px)" }} />
          <div className="gridline" style={{ top: "calc(50% - 9px)" }} />
          <div className="gridline" style={{ top: "calc(75% - 13.5px)" }} />
          <div className="gridline" style={{ bottom: "18px" }} />
          <div className="bars">
            {weekdayStats.map((w) => {
              const sumAbs = w.trades.reduce((sum, t) => sum + Math.abs(t.netPnl), 0);
              return (
                <div className="bar-col" key={w.weekday}>
                  <div className="bar" style={{ height: `${(w.tradeCount / maxCount) * 100}%` }}>
                    <span className="count">{w.tradeCount}</span>
                    {w.trades.map((t, i) => {
                      const share = sumAbs === 0 ? 100 / w.trades.length : (Math.abs(t.netPnl) / sumAbs) * 100;
                      return (
                        <div
                          key={i}
                          className={`seg ${t.netPnl >= 0 ? "w" : "l"}`}
                          style={{ height: `${share}%` }}
                        />
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="xlabels">
            {weekdayStats.map((w) => (
              <span key={w.weekday}>{w.weekday}</span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function DayWins({ dayWins, weekdayStats, sessionStats }: DayWinsProps) {
  return (
    <div className="daywins-row" data-testid="day-wins">
      <div className="daywins-left">
        <div className="daywins-top-pair">
          <WinDaysCard dayWins={dayWins} />
          <SessionsCard sessionStats={sessionStats} />
        </div>
        <BestWorstDayCard weekdayStats={weekdayStats} />
      </div>
      <WeekdayChartCard weekdayStats={weekdayStats} />
    </div>
  );
}
