// Pure TypeScript Bollinger Band and Volume analysis for weekly data.
// Period 50, StdDev 2 as requested.

export interface WeeklyCandle {
  date: string; // ISO or readable
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface BollingerResult {
  middle: number;
  upper: number;
  lower: number;
}

export interface VolumeStats {
  lastVolume: number;
  avgVolume: number; // trailing 20-week avg (or available)
  ratio: number;     // last / avg
  isSpike: boolean;  // ratio >= threshold (default 2.8)
}

export interface StockAnalysis {
  symbol: string;
  name: string;
  ltp: number;              // latest traded price (quote)
  changePct: number;        // daily % change from quote
  currency: string;
  lastWeeklyClose: number;
  weeklyBB: BollingerResult | null;
  pctAboveUpper: number | null; // (close - upper) / upper * 100   >0 means crossed
  hasCrossedUpper: boolean;     // last close > upper band (legacy - kept for reference)

  // === NEW: True "just crossed this week" breakout ===
  hasJustCrossedThisWeek: boolean;
  previousWeeklyClose: number | null;
  previousUpperBand: number | null;

  volume: VolumeStats;
  weeksAnalyzed: number;
  lastWeeklyDate: string;
  error?: string;
  // For rich modal charts (last ~42 weeks)
  recentCandles?: WeeklyCandle[];
}

// Compute simple rolling Bollinger Bands (population std dev, common for BB)
export function calculateBollinger(
  closes: number[],
  period: number = 50,
  stdDev: number = 2
): BollingerResult | null {
  if (closes.length < period) return null;

  const slice = closes.slice(-period);
  const sum = slice.reduce((a, b) => a + b, 0);
  const mean = sum / period;

  const variance = slice.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / period;
  const std = Math.sqrt(variance);

  return {
    middle: Number(mean.toFixed(2)),
    upper: Number((mean + stdDev * std).toFixed(2)),
    lower: Number((mean - stdDev * std).toFixed(2)),
  };
}

/**
 * Detects if the most recent weekly candle has freshly crossed ABOVE the Upper Bollinger Band.
 * True breakout condition:
 *   - Previous week's close was BELOW or EQUAL to the Upper Band (calculated on the prior 50 weeks)
 *   - Current week's close is ABOVE the current Upper Band
 */
export function detectFreshUpperBandCross(
  closes: number[],
  period: number = 50,
  stdDev: number = 2
): {
  hasJustCrossedThisWeek: boolean;
  currentUpper: number | null;
  previousUpper: number | null;
  previousClose: number | null;
} {
  if (closes.length < period + 1) {
    return {
      hasJustCrossedThisWeek: false,
      currentUpper: null,
      previousUpper: null,
      previousClose: null,
    };
  }

  // Current BB using last 50 closes (including the most recent candle)
  const currentBB = calculateBollinger(closes, period, stdDev);

  // Previous BB: use the 50 weeks *before* the most recent candle
  const previousWindow = closes.slice(-period - 1, -1); // exactly 50 closes ending at previous week
  const previousBB = calculateBollinger(previousWindow, period, stdDev);

  const currentClose = closes[closes.length - 1];
  const previousClose = closes[closes.length - 2];

  const hasJustCrossed =
    currentBB !== null &&
    previousBB !== null &&
    previousClose <= previousBB.upper &&
    currentClose > currentBB.upper;

  return {
    hasJustCrossedThisWeek: hasJustCrossed,
    currentUpper: currentBB?.upper ?? null,
    previousUpper: previousBB?.upper ?? null,
    previousClose: Number(previousClose.toFixed(2)),
  };
}

// Volume spike detector
export function calculateVolumeStats(
  volumes: number[],
  threshold: number = 2.8
): VolumeStats {
  if (volumes.length === 0) {
    return { lastVolume: 0, avgVolume: 0, ratio: 0, isSpike: false };
  }

  const lastVolume = volumes[volumes.length - 1];
  const lookback = Math.min(20, volumes.length - 1); // use up to 20 prior weeks

  let avgVolume = lastVolume;
  if (lookback > 0) {
    const prior = volumes.slice(-lookback - 1, -1); // exclude last
    avgVolume = prior.reduce((a, b) => a + b, 0) / prior.length;
  }

  const ratio = avgVolume > 0 ? lastVolume / avgVolume : 0;
  const isSpike = ratio >= threshold;

  return {
    lastVolume: Math.round(lastVolume),
    avgVolume: Math.round(avgVolume),
    ratio: Number(ratio.toFixed(2)),
    isSpike,
  };
}

// Main analysis function (used by API)
export function analyzeWeekly(
  symbol: string,
  name: string,
  ltp: number,
  changePct: number,
  candles: WeeklyCandle[],
  volThreshold: number = 2.8
): StockAnalysis {
  if (!candles || candles.length === 0) {
    return {
      symbol,
      name,
      ltp,
      changePct,
      currency: "INR",
      lastWeeklyClose: 0,
      weeklyBB: null,
      pctAboveUpper: null,
      hasCrossedUpper: false,
      hasJustCrossedThisWeek: false,
      previousWeeklyClose: null,
      previousUpperBand: null,
      volume: { lastVolume: 0, avgVolume: 0, ratio: 0, isSpike: false },
      weeksAnalyzed: 0,
      lastWeeklyDate: "",
      error: "No weekly data",
    };
  }

  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume);

  const bb = calculateBollinger(closes, 50, 2);
  const volStats = calculateVolumeStats(volumes, volThreshold);

  const lastCandle = candles[candles.length - 1];
  const lastClose = lastCandle.close;

  let pctAboveUpper: number | null = null;
  let hasCrossed = false;

  if (bb) {
    pctAboveUpper = Number(((lastClose - bb.upper) / bb.upper) * 100);
    hasCrossed = lastClose > bb.upper;
  }

  // === Fresh breakout detection (the key improvement) ===
  const freshCross = detectFreshUpperBandCross(closes, 50, 2);

  return {
    symbol,
    name,
    ltp: Number(ltp.toFixed(2)),
    changePct: Number(changePct.toFixed(2)),
    currency: "INR",
    lastWeeklyClose: Number(lastClose.toFixed(2)),
    weeklyBB: bb,
    pctAboveUpper: pctAboveUpper ? Number(pctAboveUpper.toFixed(2)) : null,
    hasCrossedUpper: hasCrossed,                    // kept for backward compatibility
    hasJustCrossedThisWeek: freshCross.hasJustCrossedThisWeek,
    previousWeeklyClose: freshCross.previousClose,
    previousUpperBand: freshCross.previousUpper,
    volume: volStats,
    weeksAnalyzed: candles.length,
    lastWeeklyDate: lastCandle.date,
  };
}
