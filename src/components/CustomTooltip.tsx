import React from 'react';

export interface TooltipChartPoint {
  key: string;
  label: string;
  fullTime: string;
  isoTs?: string;
  price: number;
  prevPrice?: number;
  bid?: number;
  ask?: number;
  cashPrice?: number;
  source: string;
}

export interface TooltipThemeColors {
  tooltipBg: string;
  border: string;
  text: string;
  muted: string;
  up: string;
  dn: string;
  bid: string;
  ask: string;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: TooltipChartPoint }>;
  colors: TooltipThemeColors;
  lineColor: string;
}

function fmtExactPrice(v: number | undefined, dp = 4): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return v.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: dp,
  });
}

export const CustomTooltip: React.FC<CustomTooltipProps> = ({
  active,
  payload,
  colors,
  lineColor,
}) => {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0]?.payload;
  if (!pt || !Number.isFinite(pt.price)) return null;

  const hasPrev = typeof pt.prevPrice === 'number' && Number.isFinite(pt.prevPrice) && pt.prevPrice !== 0;
  const delta = hasPrev ? pt.price - (pt.prevPrice as number) : null;
  const deltaPct = hasPrev && delta !== null ? (delta / (pt.prevPrice as number)) * 100 : null;
  const hasSpread = typeof pt.bid === 'number' && typeof pt.ask === 'number';
  const spread = hasSpread ? (pt.ask as number) - (pt.bid as number) : null;
  const hasCash = typeof pt.cashPrice === 'number' && Number.isFinite(pt.cashPrice);

  return (
    <div
      style={{
        background: colors.tooltipBg,
        border: `1px solid ${colors.border}`,
        borderRadius: 4,
        padding: '9px 12px',
        fontSize: 12,
        color: colors.text,
        fontFamily: 'var(--mono)',
        fontVariantNumeric: 'tabular-nums',
        boxShadow: '0 6px 16px rgba(0,0,0,0.22)',
        minWidth: 215,
        pointerEvents: 'none',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          gap: 10,
          color: colors.muted,
          fontSize: 10.5,
          marginBottom: 5,
          borderBottom: `1px dashed ${colors.border}`,
          paddingBottom: 4,
        }}
      >
        <span>{pt.fullTime}</span>
        <span>{pt.source}</span>
      </div>

      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
        <span style={{ color: colors.muted, fontSize: 11 }}>LME 3M / ALI</span>
        <span style={{ fontWeight: 700, fontSize: 15, color: lineColor }}>
          ${fmtExactPrice(pt.price, 4)} <small style={{ fontSize: 10, color: colors.muted }}>USD/mt</small>
        </span>
      </div>

      {hasCash && (
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginTop: 3 }}>
          <span style={{ color: colors.bid }}>LME Cash</span>
          <span>
            ${fmtExactPrice(pt.cashPrice, 2)} (C−3M:{' '}
            {(pt.cashPrice as number) - pt.price >= 0 ? '+' : ''}
            {((pt.cashPrice as number) - pt.price).toFixed(2)})
          </span>
        </div>
      )}

      {delta !== null && deltaPct !== null && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 11,
            marginTop: 3,
            color: delta >= 0 ? colors.up : colors.dn,
          }}
        >
          <span style={{ color: colors.muted }}>Δ vs prev point</span>
          <span>
            {delta >= 0 ? '+' : ''}
            {fmtExactPrice(delta, 4)} ({deltaPct >= 0 ? '+' : ''}
            {deltaPct.toFixed(3)}%)
          </span>
        </div>
      )}

      {hasSpread && (
        <div
          style={{
            marginTop: 5,
            paddingTop: 4,
            borderTop: `1px dashed ${colors.border}`,
            fontSize: 11,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: colors.bid }}>Bid</span>
            <span>${fmtExactPrice(pt.bid, 4)}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ color: colors.ask }}>Ask</span>
            <span>${fmtExactPrice(pt.ask, 4)}</span>
          </div>
          {spread !== null && (
            <div style={{ display: 'flex', justifyContent: 'space-between', color: colors.muted }}>
              <span>Spread</span>
              <span>${fmtExactPrice(spread, 2)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
