import { NextRequest, NextResponse } from "next/server";
import YahooFinance from "yahoo-finance2";
import { analyzeWeekly, WeeklyCandle, StockAnalysis } from "@/lib/bollinger";
import { getDisplayName } from "@/lib/nse-universe";

const yf = new YahooFinance();

// Cache simple in-memory (per server instance) to reduce repeated Yahoo hits during a scan session
const quoteCache = new Map<string, { data: any; ts: number }>();
const histCache = new Map<string, { data: any[]; ts: number }>();
const CACHE_TTL = 1000 * 60 * 4; // 4 minutes

function getCached<T>(map: Map<string, { data: T; ts: number }>, key: string): T | null {
  const hit = map.get(key);
  if (hit && Date.now() - hit.ts < CACHE_TTL) return hit.data;
  return null;
}

function setCached<T>(map: Map<string, { data: T; ts: number }>, key: string, data: T) {
  map.set(key, { data, ts: Date.now() });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { symbol, volThreshold = 2.8 } = body;

    if (!symbol || typeof symbol !== "string") {
      return NextResponse.json({ error: "symbol is required" }, { status: 400 });
    }

    const sym = symbol.toUpperCase().endsWith(".NS") ? symbol.toUpperCase() : `${symbol.toUpperCase()}.NS`;

    // 1. Quote for LTP + daily change + nice name
    let quote: any = getCached(quoteCache, sym);
    if (!quote) {
      try {
        quote = await yf.quote(sym);
        setCached(quoteCache, sym, quote);
      } catch (e) {
        return NextResponse.json({ error: `Failed to fetch quote for ${sym}` }, { status: 502 });
      }
    }

    const ltp = quote.regularMarketPrice ?? quote.postMarketPrice ?? 0;
    const changePct = quote.regularMarketChangePercent ?? 0;
    const displayName = quote.shortName || quote.longName || quote.displayName || getDisplayName(sym);

    // 2. Weekly data via modern chart() endpoint (historical() is deprecated by Yahoo)
    let hist: any[] = getCached(histCache, sym) || [];
    if (hist.length === 0) {
      try {
        const start = new Date();
        start.setFullYear(start.getFullYear() - 2);

        const chartResult = await yf.chart(sym, {
          period1: start,
          interval: "1wk",
        });

        hist = chartResult.quotes || [];
        setCached(histCache, sym, hist);
      } catch (e) {
        console.error("Chart fetch failed for", sym, e);
        return NextResponse.json({ error: `Failed to fetch weekly history for ${sym}` }, { status: 502 });
      }
    }

    if (!hist || hist.length === 0) {
      return NextResponse.json({ error: `No historical weekly data for ${sym}` }, { status: 404 });
    }

    // Map to our candle shape (Yahoo returns { date: Date, open, high, low, close, volume, ... })
    const candles: WeeklyCandle[] = hist
      .filter((h: any) => h.close != null && h.volume != null)
      .map((h: any) => ({
        date: new Date(h.date).toISOString().split("T")[0],
        timestamp: new Date(h.date).getTime(),
        open: Number(h.open),
        high: Number(h.high),
        low: Number(h.low),
        close: Number(h.close),
        volume: Number(h.volume),
      }))
      .sort((a, b) => a.timestamp - b.timestamp); // ensure oldest first

    // Run the analysis
    const analysis: StockAnalysis = analyzeWeekly(
      sym,
      displayName,
      ltp,
      changePct,
      candles,
      volThreshold
    );

    // Attach trimmed recent candles for beautiful modal charts (client recomputes BB if needed)
    const recentCandles = candles.slice(-42);

    return NextResponse.json({
      ...analysis,
      recentCandles,
    });
  } catch (err: any) {
    console.error("Analyze error:", err);
    return NextResponse.json({ error: err?.message || "Internal error" }, { status: 500 });
  }
}
