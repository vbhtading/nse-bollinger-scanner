"use client";

import React, { useState, useMemo, useCallback } from "react";
import { 
  Play, Pause, RefreshCw, Download, Search, X, TrendingUp, 
  AlertTriangle, BarChart3, Clock, Target 
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { toast } from "sonner";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from "recharts";
import { format } from "date-fns";

import { NSE_UNIVERSE } from "@/lib/nse-universe";
import type { StockAnalysis, WeeklyCandle } from "@/lib/bollinger";
import { formatINR, formatNumber, formatPercent, runWithConcurrency } from "@/lib/utils";

// Types
type ScanResult = StockAnalysis & { scannedAt: string };

const VOL_DEFAULT = 2.8;
const PRICE_MIN = 50;
const PRICE_MAX = 700;
const CONCURRENCY = 7; // Yahoo friendly

export default function BollySweepDashboard() {
  // Config
  const [volThreshold, setVolThreshold] = useState(VOL_DEFAULT);
  const [priceFilterEnabled, setPriceFilterEnabled] = useState(true);

  // Universe + custom
  const [customSymbols, setCustomSymbols] = useState<string[]>([]);
  const [customInput, setCustomInput] = useState("");

  // Scan state
  const [isScanning, setIsScanning] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<ScanResult[]>([]);
  const [lastScan, setLastScan] = useState<Date | null>(null);

  // UI
  const [searchTerm, setSearchTerm] = useState("");
  const [onlyCrossers, setOnlyCrossers] = useState(true); // default focus on signals
  const [onlySpikes, setOnlySpikes] = useState(false);
  const [sortConfig, setSortConfig] = useState<{ key: keyof ScanResult | "volRatio"; dir: "asc" | "desc" }>({ 
    key: "pctAboveUpper", dir: "desc" 
  });
  const [selectedStock, setSelectedStock] = useState<ScanResult | null>(null);

  // Derived universe
  const fullUniverse = useMemo(() => {
    const base = [...NSE_UNIVERSE];
    const extra = customSymbols.filter(s => !base.includes(s));
    return [...base, ...extra];
  }, [customSymbols]);

  // Current filtered candidates (price unknown until scanned)
  const inRangeCount = useMemo(() => results.length, [results]);

  // KPIs - Now using strict "just crossed this week"
  const freshCrossers = useMemo(() => results.filter(r => r.hasJustCrossedThisWeek), [results]);
  const highConviction = useMemo(() => results.filter(r => r.hasJustCrossedThisWeek && r.volume.isSpike), [results]);

  // Filtered + sorted table data
  const filteredResults = useMemo(() => {
    let data = [...results];

    // Search
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      data = data.filter(r =>
        r.symbol.toLowerCase().includes(q) ||
        r.name.toLowerCase().includes(q)
      );
    }

    // Filters - using strict "just crossed this week"
    if (onlyCrossers) data = data.filter(r => r.hasJustCrossedThisWeek);
    if (onlySpikes) data = data.filter(r => r.volume.isSpike);

    // Sort
    data.sort((a, b) => {
      let valA: any;
      let valB: any;

      if (sortConfig.key === "volRatio") {
        valA = a.volume.ratio;
        valB = b.volume.ratio;
      } else {
        valA = (a as any)[sortConfig.key];
        valB = (b as any)[sortConfig.key];
      }

      // Handle nulls
      if (valA == null) valA = -999999;
      if (valB == null) valB = -999999;

      if (valA < valB) return sortConfig.dir === "asc" ? -1 : 1;
      if (valA > valB) return sortConfig.dir === "asc" ? 1 : -1;
      return 0;
    });

    return data;
  }, [results, searchTerm, onlyCrossers, onlySpikes, sortConfig]);

  // Add custom symbol
  const addCustomSymbol = useCallback(() => {
    const sym = customInput.trim().toUpperCase();
    if (!sym) return;

    let normalized = sym;
    if (!normalized.endsWith(".NS")) normalized += ".NS";

    if (fullUniverse.includes(normalized)) {
      toast.info(`${normalized} is already in the universe`);
      setCustomInput("");
      return;
    }

    setCustomSymbols(prev => [...prev, normalized]);
    setCustomInput("");
    toast.success(`Added ${normalized} to scan list`);
  }, [customInput, fullUniverse]);

  const removeCustom = (sym: string) => {
    setCustomSymbols(prev => prev.filter(s => s !== sym));
    // also remove from results if present
    setResults(prev => prev.filter(r => r.symbol !== sym));
  };

  // Core: analyze one symbol via API
  async function analyzeOne(symbol: string): Promise<ScanResult | null> {
    try {
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol, volThreshold }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        console.warn(`Analyze failed for ${symbol}:`, err);
        return null;
      }

      const data: StockAnalysis = await res.json();

      // Price filter (applied post-fetch)
      if (priceFilterEnabled && (data.ltp < PRICE_MIN || data.ltp > PRICE_MAX)) {
        return null; // filtered out
      }

      return {
        ...data,
        scannedAt: new Date().toISOString(),
      };
    } catch (e) {
      console.error("Fetch error:", symbol, e);
      return null;
    }
  }

  // Main scan orchestrator (progressive)
  const startScan = async () => {
    if (isScanning) return;

    setIsScanning(true);
    setIsPaused(false);
    setResults([]); // fresh scan
    setSearchTerm("");
    setProgress({ done: 0, total: 0 });

    const universe = [...fullUniverse];
    setProgress({ done: 0, total: universe.length });

    const newResults: ScanResult[] = [];
    let doneCount = 0;

    const worker = async (symbol: string) => {
      if (isPaused) {
        // simple cooperative pause
        await new Promise(r => setTimeout(r, 120));
      }

      const result = await analyzeOne(symbol);
      doneCount++;

      setProgress({ done: doneCount, total: universe.length });

      if (result) {
        newResults.push(result);
        // live update UI (sort of streaming)
        setResults(prev => {
          const merged = [...prev, result];
          // de-dupe just in case
          const deduped = Array.from(new Map(merged.map(r => [r.symbol, r])).values());
          return deduped;
        });
      }
    };

    try {
      await runWithConcurrency(universe, CONCURRENCY, worker);

      const final = newResults;
      setResults(final);
      setLastScan(new Date());

      const crossed = final.filter(r => r.hasCrossedUpper).length;
      const spikes = final.filter(r => r.hasCrossedUpper && r.volume.isSpike).length;

      if (crossed > 0) {
        toast.success(`${crossed} weekly BB(50,2) breakout${crossed > 1 ? "s" : ""} found`, {
          description: spikes > 0 ? `${spikes} with serious volume spike` : undefined,
        });
      } else {
        toast.info("Scan complete — no new weekly upper band crosses in current price band");
      }
    } catch (e) {
      toast.error("Scan encountered an error");
    } finally {
      setIsScanning(false);
      setIsPaused(false);
      setProgress({ done: 0, total: 0 });
    }
  };

  const pauseScan = () => {
    setIsPaused(!isPaused);
    if (!isPaused) toast("Scan paused");
    else toast("Resuming scan...");
  };

  const resetAll = () => {
    setResults([]);
    setLastScan(null);
    setProgress({ done: 0, total: 0 });
    setSearchTerm("");
    setOnlyCrossers(true);
    setOnlySpikes(false);
    toast("Dashboard reset");
  };

  // Sorting helper
  const toggleSort = (key: any) => {
    setSortConfig(current => ({
      key,
      dir: current.key === key && current.dir === "desc" ? "asc" : "desc",
    }));
  };

  // Export CSV
  const exportCSV = () => {
    if (filteredResults.length === 0) {
      toast.error("No data to export");
      return;
    }

    const headers = [
      "Symbol", "Name", "LTP", "DailyChange%", "LastWeeklyClose", "UpperBB", 
      "%AboveUpper", "FreshCrossThisWeek", "PrevWeekClose", "PrevUpperBand", 
      "LastVol", "AvgVol", "VolRatio", "VolSpike", "LastWeeklyDate"
    ];

    const rows = filteredResults.map(r => [
      r.symbol,
      `"${r.name.replace(/"/g, '""')}"`,
      r.ltp,
      r.changePct,
      r.lastWeeklyClose,
      r.weeklyBB?.upper ?? "",
      r.pctAboveUpper ?? "",
      r.hasJustCrossedThisWeek ? "YES" : "NO",
      r.previousWeeklyClose ?? "",
      r.previousUpperBand ?? "",
      r.volume.lastVolume,
      r.volume.avgVolume,
      r.volume.ratio,
      r.volume.isSpike ? "YES" : "NO",
      r.lastWeeklyDate,
    ]);

    const csv = [headers.join(","), ...rows.map(r => r.join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `bollysweep_${format(new Date(), "yyyy-MM-dd")}.csv`;
    link.click();
    URL.revokeObjectURL(url);

    toast.success(`Exported ${filteredResults.length} rows`);
  };

  // Open detail modal
  const openDetail = (stock: ScanResult) => {
    setSelectedStock(stock);
  };

  // Quick analyze single custom (from input)
  const quickAnalyze = async () => {
    if (!customInput.trim()) return;
    let sym = customInput.trim().toUpperCase();
    if (!sym.endsWith(".NS")) sym += ".NS";

    setCustomInput("");
    toast.loading(`Analyzing ${sym}...`, { id: "quick" });

    const res = await analyzeOne(sym);
    toast.dismiss("quick");

    if (res) {
      setResults(prev => {
        const without = prev.filter(r => r.symbol !== res.symbol);
        return [...without, res];
      });
      setLastScan(new Date());
      toast.success(`${sym} analyzed`);
      if (res.hasCrossedUpper) {
        openDetail(res);
      }
    } else {
      toast.error(`Could not analyze ${sym}`);
    }
  };

  // Chart data for modal (simple but beautiful)
  const chartData = useMemo(() => {
    if (!selectedStock?.recentCandles?.length) return [];

    return selectedStock.recentCandles.map((c, idx) => ({
      week: c.date.slice(5), // MM-DD
      close: Number(c.close.toFixed(2)),
      upper: selectedStock.weeklyBB?.upper ?? null,
      middle: selectedStock.weeklyBB?.middle ?? null,
    }));
  }, [selectedStock]);

  return (
    <div className="min-h-screen bg-[#0a0f1a] text-zinc-200">
      {/* Top Bar */}
      <div className="border-b border-white/10 bg-[#0a0f1a]/95 backdrop-blur-lg sticky top-0 z-50">
        <div className="max-w-[1400px] mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/10 flex items-center justify-center">
                <Target className="w-5 h-5 text-emerald-400" />
              </div>
              <div>
                <div className="font-semibold tracking-tighter text-2xl">BollySweep</div>
                <div className="text-[10px] text-emerald-400/70 -mt-1">NSE WEEKLY BB(50,2)</div>
              </div>
            </div>
            <div className="ml-3 px-3 py-1 rounded-full bg-white/5 text-xs font-medium border border-white/10">
              Data via Yahoo Finance
            </div>
          </div>

          <div className="flex items-center gap-4 text-sm">
            <div className="flex items-center gap-2 text-zinc-400">
              <Clock className="w-4 h-4" />
              {lastScan ? `Last scan: ${format(lastScan, "HH:mm")}` : "Ready to scan"}
            </div>
            <button
              onClick={resetAll}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg hover:bg-white/5 border border-white/10 text-xs"
            >
              <RefreshCw className="w-3.5 h-3.5" /> RESET
            </button>
          </div>
        </div>
      </div>

      <div className="max-w-[1400px] mx-auto px-6 pt-8 pb-24">
        {/* Hero Header */}
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4 mb-8">
          <div>
            <div className="uppercase tracking-[3px] text-emerald-400 text-xs font-semibold mb-1">TECHNICAL SCANNER</div>
            <h1 className="text-6xl font-semibold tracking-tighter">Weekly Bollinger Breakouts</h1>
            <p className="mt-3 max-w-2xl text-lg text-zinc-400">
              Scans NSE stocks priced ₹50–700. Detects stocks that <span className="font-semibold text-emerald-400">freshly crossed above</span> their 50-week Upper Bollinger Band (2σ) <span className="font-medium">on the most recent weekly candle</span> (previous week was below or at the band). Also flags serious volume spikes.
            </p>
          </div>

          <div className="flex flex-col items-end gap-2">
            <button
              onClick={startScan}
              disabled={isScanning}
              className="flex items-center justify-center gap-3 px-8 h-14 rounded-2xl bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 disabled:bg-zinc-700 disabled:text-zinc-400 transition-all text-lg font-semibold shadow-lg shadow-emerald-950/50"
            >
              {isScanning ? (
                <>SCANNING… <RefreshCw className="w-5 h-5 animate-spin" /></>
              ) : (
                <> <Play className="w-5 h-5" /> SCAN FOR FRESH BB BREAKOUTS </>
              )}
            </button>
            <div className="text-[11px] text-zinc-500">~45–90 seconds • {CONCURRENCY} concurrent</div>
          </div>
        </div>

        {/* Controls Row */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 mb-6">
          {/* Price Range + Vol Threshold */}
          <div className="lg:col-span-5 card p-5">
            <div className="flex items-center justify-between mb-4">
              <div className="font-medium flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-emerald-400" /> SCAN FILTERS
              </div>
              <button
                onClick={() => setPriceFilterEnabled(!priceFilterEnabled)}
                className="text-xs px-3 py-1 rounded-full border border-white/10 hover:bg-white/5"
              >
                {priceFilterEnabled ? "₹50–700 ENABLED" : "PRICE FILTER OFF"}
              </button>
            </div>

            <div className="space-y-5">
              {/* Volume Threshold */}
              <div>
                <div className="flex justify-between text-sm mb-2">
                  <div>Volume Spike Threshold</div>
                  <div className="font-mono text-emerald-400 font-semibold">{volThreshold.toFixed(1)}×</div>
                </div>
                <input
                  type="range"
                  min={2.0}
                  max={4.0}
                  step={0.1}
                  value={volThreshold}
                  onChange={(e) => setVolThreshold(parseFloat(e.target.value))}
                  className="w-full"
                  disabled={isScanning}
                />
                <div className="flex justify-between text-[10px] text-zinc-500 mt-1">
                  <div>2.0× (mild)</div>
                  <div>4.0× (extreme)</div>
                </div>
              </div>

              <div className="text-xs text-zinc-400">
                “Serious volume spike” = last weekly volume ≥ {volThreshold}× the 20-week average.
              </div>
            </div>
          </div>

          {/* Universe Info + Custom Adder */}
          <div className="lg:col-span-7 card p-5">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4">
              <div className="flex-1">
                <div className="text-sm text-zinc-400 mb-1">UNIVERSE</div>
                <div className="text-3xl font-semibold tracking-tight">
                  {fullUniverse.length} <span className="text-base font-normal text-zinc-400">liquid NSE stocks</span>
                </div>
                <div className="text-emerald-400/80 text-xs mt-0.5">
                  Price filter applied live after each quote
                </div>
              </div>

              {/* Custom symbols */}
              <div className="flex-1 min-w-[260px]">
                <div className="text-sm text-zinc-400 mb-1.5">ADD CUSTOM STOCK</div>
                <div className="flex gap-2">
                  <input
                    value={customInput}
                    onChange={(e) => setCustomInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") quickAnalyze();
                    }}
                    placeholder="TATACHEM or SBIN.NS"
                    className="flex-1 px-4 h-10 rounded-xl text-sm border border-white/10 focus:border-emerald-500/60"
                  />
                  <button
                    onClick={quickAnalyze}
                    className="px-5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-sm font-medium"
                  >
                    ANALYZE
                  </button>
                  <button
                    onClick={addCustomSymbol}
                    className="px-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10"
                  >
                    +
                  </button>
                </div>
                {customSymbols.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {customSymbols.map(sym => (
                      <div key={sym} className="flex items-center gap-1 text-xs bg-zinc-900 border border-white/10 pl-3 pr-1 py-0.5 rounded-full">
                        {sym}
                        <button onClick={() => removeCustom(sym)} className="pl-1 pr-2 text-zinc-400 hover:text-white">×</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Progress bar during scan */}
        <AnimatePresence>
          {isScanning && progress.total > 0 && (
            <div className="mb-6 card p-4">
              <div className="flex items-center justify-between mb-2 text-sm">
                <div className="font-medium flex items-center gap-2">
                  {isPaused ? "PAUSED" : "SCANNING IN PROGRESS"}
                  <span className="font-mono text-emerald-400">{progress.done} / {progress.total}</span>
                </div>
                <button onClick={pauseScan} className="flex items-center gap-1.5 text-xs px-3 py-1 rounded-lg border border-white/10 hover:bg-white/5">
                  {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />} {isPaused ? "RESUME" : "PAUSE"}
                </button>
              </div>
              <div className="progress">
                <div className="progress-bar" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
              </div>
              <div className="text-[11px] text-zinc-500 mt-1.5">Fetching quotes + 2 years of weekly candles from Yahoo • Computing BB(50,2) + volume ratios live</div>
            </div>
          )}
        </AnimatePresence>

        {/* KPI Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          <div className="card p-5">
            <div className="text-xs uppercase tracking-widest text-zinc-400">Analyzed (in range)</div>
            <div className="text-5xl font-semibold tabular-nums mt-2">{inRangeCount}</div>
            <div className="text-emerald-400 text-sm mt-1">stocks between ₹{PRICE_MIN}–{PRICE_MAX}</div>
          </div>

          <div className="card p-5 border-emerald-500/30">
            <div className="text-xs uppercase tracking-widest text-emerald-400">FRESH BREAKOUT THIS WEEK</div>
            <div className="text-5xl font-semibold tabular-nums mt-2 text-emerald-400">{freshCrossers.length}</div>
            <div className="text-sm mt-1 text-emerald-300/80">Crossed <span className="font-semibold">above</span> Upper BB(50,2) on the latest weekly candle</div>
          </div>

          <div className="card p-5 border-amber-500/30">
            <div className="text-xs uppercase tracking-widest text-amber-400">HIGH CONVICTION</div>
            <div className="text-5xl font-semibold tabular-nums mt-2 text-amber-400">{highConviction.length}</div>
            <div className="text-sm mt-1 text-amber-300/80">Fresh BB cross this week + serious volume spike (≥{volThreshold}×)</div>
          </div>

          <div className="card p-5 flex flex-col justify-between">
            <div>
              <div className="text-xs uppercase tracking-widest text-zinc-400">LAST UPDATED</div>
              <div className="text-2xl font-semibold mt-1">
                {lastScan ? format(lastScan, "dd MMM yyyy • HH:mm") : "—"}
              </div>
            </div>
            <button
              onClick={exportCSV}
              disabled={filteredResults.length === 0}
              className="mt-4 self-start flex items-center gap-2 text-xs px-4 h-9 rounded-xl border border-white/10 hover:bg-white/5 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" /> EXPORT CSV
            </button>
          </div>
        </div>

        {/* FRESH BREAKOUT CARDS — Only stocks that crossed THIS week */}
        {freshCrossers.length > 0 && (
          <div className="mb-8">
            <div className="flex items-center gap-3 mb-4 px-1">
              <TrendingUp className="w-5 h-5 text-emerald-400" />
              <div className="font-semibold text-xl tracking-tight">Fresh Weekly BB Breakouts</div>
              <div className="text-xs px-2.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                {freshCrossers.length} STOCKS CROSSED THIS WEEK
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4">
              <AnimatePresence>
                {freshCrossers.slice(0, 12).map((stock, idx) => {
                  const isHighConv = stock.volume.isSpike;
                  return (
                    <motion.div
                      key={stock.symbol}
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: Math.min(idx * 0.015, 0.3) }}
                      onClick={() => openDetail(stock)}
                      className={`signal-card p-5 cursor-pointer group ${isHighConv ? "spike" : ""}`}
                    >
                      <div className="flex justify-between items-start">
                        <div>
                          <div className="font-mono text-xl font-semibold tracking-tighter group-hover:text-emerald-400 transition-colors">{stock.symbol.replace(".NS", "")}</div>
                          <div className="text-xs text-zinc-400 line-clamp-1 pr-2">{stock.name}</div>
                        </div>
                        <div className="text-right">
                          <div className="font-semibold tabular-nums">{formatINR(stock.ltp)}</div>
                          <div className={`text-xs ${stock.changePct >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                            {formatPercent(stock.changePct)}
                          </div>
                        </div>
                      </div>

                      <div className="mt-5 pt-4 border-t border-white/10 flex items-center justify-between text-sm">
                        <div>
                          <div className="text-[10px] text-zinc-400">FRESH CROSS THIS WEEK</div>
                          <div className="text-emerald-400 font-semibold text-lg tabular-nums">
                            +{stock.pctAboveUpper?.toFixed(1)}%
                          </div>
                        </div>

                        <div className="text-right">
                          <div className="text-[10px] text-zinc-400">VOL RATIO</div>
                          <div className={`font-semibold tabular-nums ${isHighConv ? "text-amber-400" : ""}`}>
                            {stock.volume.ratio}×
                            {isHighConv && <span className="ml-1 text-[9px] text-amber-400">SPIKE</span>}
                          </div>
                        </div>
                      </div>

                      {isHighConv && (
                        <div className="mt-3 text-amber-400 text-xs flex items-center gap-1">
                          <AlertTriangle className="w-3.5 h-3.5" /> HIGH CONVICTION — Volume surge + band break
                        </div>
                      )}
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>
            {freshCrossers.length > 12 && (
              <div className="text-center text-xs text-zinc-400 mt-3">Showing top 12 • See full table below for all</div>
            )}
          </div>
        )}

        {/* Full Data Table + Filters */}
        <div className="card p-2">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 px-4 pt-4 pb-3">
            <div className="font-semibold flex items-center gap-3">
              FULL SCAN RESULTS
              <span className="text-emerald-400 text-sm font-normal">({filteredResults.length} shown)</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Search */}
              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-3 text-zinc-400" />
                <input
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search symbol or name..."
                  className="pl-9 w-64 h-9 rounded-xl text-sm border border-white/10"
                />
              </div>

              {/* Toggles */}
              <button
                onClick={() => setOnlyCrossers(!onlyCrossers)}
                className={`h-9 px-4 rounded-xl text-xs font-medium border ${onlyCrossers ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" : "border-white/10 hover:bg-white/5"}`}
              >
                ONLY FRESH CROSSES THIS WEEK
              </button>
              <button
                onClick={() => setOnlySpikes(!onlySpikes)}
                className={`h-9 px-4 rounded-xl text-xs font-medium border ${onlySpikes ? "bg-amber-500/10 text-amber-400 border-amber-500/30" : "border-white/10 hover:bg-white/5"}`}
              >
                ONLY VOLUME SPIKES
              </button>

              <button
                onClick={() => { setSearchTerm(""); setOnlyCrossers(false); setOnlySpikes(false); }}
                className="h-9 px-3 text-xs border border-white/10 rounded-xl hover:bg-white/5"
              >
                CLEAR FILTERS
              </button>
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto">
            <table className="data-table w-full text-sm">
              <thead>
                <tr className="table-header text-xs">
                  <th className="text-left pl-5 py-3 cursor-pointer" onClick={() => toggleSort("symbol")}>SYMBOL</th>
                  <th className="text-left py-3 cursor-pointer" onClick={() => toggleSort("name")}>NAME</th>
                  <th className="text-right py-3 cursor-pointer" onClick={() => toggleSort("ltp")}>LTP (₹)</th>
                  <th className="text-right py-3 cursor-pointer" onClick={() => toggleSort("changePct")}>DAY CHG</th>
                  <th className="text-right py-3 cursor-pointer" onClick={() => toggleSort("lastWeeklyClose")}>WK CLOSE</th>
                  <th className="text-right py-3 cursor-pointer" onClick={() => toggleSort("weeklyBB")}>UPPER BB</th>
                  <th className="text-right py-3 cursor-pointer" onClick={() => toggleSort("pctAboveUpper")}>% vs UPPER</th>
                  <th className="text-right py-3 cursor-pointer" onClick={() => toggleSort("volRatio")}>VOL RATIO</th>
                  <th className="text-center py-3">SIGNALS</th>
                  <th className="w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-sm font-medium">
                {filteredResults.length === 0 && (
                  <tr>
                    <td colSpan={10} className="py-16 text-center text-zinc-400">
                      {results.length === 0 
                        ? "No data yet. Hit the big green SCAN button above." 
                        : "No stocks match the current filters."}
                    </td>
                  </tr>
                )}

                {filteredResults.map((row) => {
                  const crossed = row.hasJustCrossedThisWeek;   // strict fresh cross
                  const spiked = row.volume.isSpike;
                  return (
                    <tr key={row.symbol} className="group">
                      <td className="pl-5 py-3 font-mono text-emerald-300 font-semibold tracking-tight">{row.symbol.replace(".NS", "")}</td>
                      <td className="py-3 text-zinc-300 pr-4 max-w-[210px] truncate">{row.name}</td>

                      <td className="text-right py-3 tabular-nums font-medium">{formatINR(row.ltp)}</td>
                      <td className={`text-right py-3 tabular-nums ${row.changePct >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                        {formatPercent(row.changePct)}
                      </td>

                      <td className="text-right py-3 tabular-nums">{formatINR(row.lastWeeklyClose)}</td>
                      <td className="text-right py-3 tabular-nums text-zinc-400">{row.weeklyBB ? formatINR(row.weeklyBB.upper) : "—"}</td>

                      <td className="text-right py-3">
                        {crossed ? (
                          <span className="font-semibold text-emerald-400 tabular-nums">+{row.pctAboveUpper}%</span>
                        ) : (
                          <span className="text-zinc-400 tabular-nums">{row.pctAboveUpper ?? "—"}%</span>
                        )}
                      </td>

                      <td className="text-right py-3 font-medium tabular-nums">
                        <span className={spiked ? "text-amber-400" : ""}>{row.volume.ratio}×</span>
                      </td>

                      <td className="text-center py-3">
                        <div className="flex items-center justify-center gap-1.5">
                          {crossed && <span className="badge badge-green">FRESH CROSS</span>}
                          {spiked && <span className="badge badge-amber">VOL SPIKE</span>}
                          {!crossed && !spiked && <span className="badge badge-gray">—</span>}
                        </div>
                      </td>

                      <td className="pr-4">
                        <button
                          onClick={() => openDetail(row)}
                          className="opacity-60 group-hover:opacity-100 text-xs px-3 py-1 border border-white/10 rounded-lg hover:bg-white/5"
                        >
                          DETAILS
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {results.length > 0 && (
            <div className="px-4 py-3 text-xs text-zinc-400 flex justify-between items-center border-t border-white/10">
              <div>
                Bollinger Bands (50 period, 2 std). Volume spike = last week vs trailing 20w avg. 
                All times in IST. Not investment advice.
              </div>
              <div>{results.length} total • {freshCrossers.length} fresh breakouts this week</div>
            </div>
          )}
        </div>

        {/* Footer note */}
        <div className="mt-8 text-center text-xs text-zinc-500">
          50-week Upper Bollinger Band crosses on weekly candles are relatively rare and often mark powerful momentum moves. 
          Always combine with other confluence and risk management.
        </div>
      </div>

      {/* DETAIL MODAL */}
      <AnimatePresence>
        {selectedStock && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4" onClick={() => setSelectedStock(null)}>
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 20 }}
              transition={{ type: "spring", bounce: 0.02, duration: 0.2 }}
              onClick={e => e.stopPropagation()}
              className="modal w-full max-w-[980px] bg-[#0f1629] border border-white/10 rounded-3xl overflow-hidden"
            >
              {/* Modal Header */}
              <div className="px-7 pt-6 pb-4 flex items-start justify-between border-b border-white/10 bg-black/20">
                <div>
                  <div className="flex items-center gap-3">
                    <div className="font-mono text-4xl font-semibold tracking-[-2.2px]">{selectedStock.symbol.replace(".NS", "")}</div>
                    {selectedStock.hasCrossedUpper && <span className="badge badge-green mt-1">WEEKLY BB CROSS</span>}
                    {selectedStock.volume.isSpike && <span className="badge badge-amber mt-1">VOLUME SPIKE</span>}
                  </div>
                  <div className="text-zinc-400 text-lg mt-0.5">{selectedStock.name}</div>
                </div>
                <button onClick={() => setSelectedStock(null)} className="p-2 -mr-2 text-zinc-400 hover:text-white">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-7 space-y-8">
                {/* Key metrics row */}
                <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                  {[
                    { label: "Last Traded Price", val: formatINR(selectedStock.ltp) },
                    { label: "Daily Change", val: formatPercent(selectedStock.changePct), positive: selectedStock.changePct >= 0 },
                    { label: "Last Weekly Close", val: formatINR(selectedStock.lastWeeklyClose) },
                    { label: "Upper Band (50,2)", val: selectedStock.weeklyBB ? formatINR(selectedStock.weeklyBB.upper) : "—" },
                    { label: "% Above Upper Band", val: selectedStock.pctAboveUpper != null ? `+${selectedStock.pctAboveUpper}%` : "—", highlight: true },
                  ].map((m, i) => (
                    <div key={i} className="rounded-2xl bg-black/30 border border-white/10 p-4">
                      <div className="text-[10px] tracking-widest text-zinc-400">{m.label}</div>
                      <div className={`mt-2 text-3xl font-semibold tabular-nums ${m.positive === false ? "text-rose-400" : m.highlight ? "text-emerald-400" : ""}`}>
                        {m.val}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Volume section */}
                <div className="rounded-2xl border border-white/10 bg-black/20 p-6">
                  <div className="uppercase text-xs text-amber-400 tracking-[1px] mb-2">VOLUME PROFILE</div>
                  <div className="flex items-baseline gap-4 flex-wrap">
                    <div>
                      <span className="text-5xl font-semibold tabular-nums">{selectedStock.volume.ratio}</span>
                      <span className="text-xl text-zinc-400 ml-1">×</span>
                    </div>
                    <div className="text-lg text-zinc-400">last week vs 20-week average</div>
                    {selectedStock.volume.isSpike && (
                      <div className="badge badge-amber ml-2 text-sm">SERIOUS SPIKE DETECTED</div>
                    )}
                  </div>
                  <div className="text-sm text-zinc-400 mt-3">
                    Last week volume: <span className="text-white font-medium">{formatNumber(selectedStock.volume.lastVolume)}</span> &nbsp;•&nbsp; 20w avg: <span className="text-white font-medium">{formatNumber(selectedStock.volume.avgVolume)}</span>
                  </div>
                </div>

                {/* Chart */}
                {chartData.length > 3 && (
                  <div>
                    <div className="text-sm font-medium mb-3 px-1 flex items-center gap-2">
                      WEEKLY PRICE ACTION — LAST {chartData.length} WEEKS
                      <span className="text-emerald-400/70 text-xs">(Upper band shown as reference)</span>
                    </div>
                    <div className="chart-container p-4 border border-white/10 rounded-2xl h-[320px]">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={chartData}>
                          <CartesianGrid strokeDasharray="2 2" stroke="#1f2937" />
                          <XAxis dataKey="week" tick={{ fontSize: 10, fill: "#64748b" }} />
                          <YAxis 
                            domain={["auto", "auto"]} 
                            tick={{ fontSize: 11, fill: "#64748b" }} 
                            tickFormatter={(v) => "₹" + v} 
                          />
                          <Tooltip 
                            contentStyle={{ background: "#111827", border: "1px solid #334155", borderRadius: "8px" }} 
                            formatter={(val: any) => ["₹" + val, ""]}
                          />
                          <Line type="natural" dataKey="close" stroke="#34d399" strokeWidth={2.5} dot={false} name="Weekly Close" />
                          <Line 
                            type="step" 
                            dataKey="upper" 
                            stroke="#f59e0b" 
                            strokeWidth={2} 
                            strokeDasharray="4 3" 
                            dot={false} 
                            name="Upper BB (latest)" 
                          />
                          <Line 
                            type="step" 
                            dataKey="middle" 
                            stroke="#64748b" 
                            strokeWidth={1.5} 
                            strokeDasharray="2 2" 
                            dot={false} 
                            name="Middle Band" 
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="text-[10px] text-center text-zinc-500 mt-2">
                      Solid green = weekly closing price. Dashed amber = current 50-week upper band level.
                    </div>
                  </div>
                )}

                {/* Interpretation - Fresh Cross focused */}
                <div className="text-sm leading-relaxed text-zinc-300 border-l-2 border-emerald-500/40 pl-4">
                  {selectedStock.hasJustCrossedThisWeek ? (
                    <>
                      <span className="text-emerald-400 font-semibold">Fresh breakout this week!</span> The stock closed <span className="font-semibold">above</span> its 50-week Upper Bollinger Band on the latest weekly candle 
                      (<span className="font-medium">+{selectedStock.pctAboveUpper}%</span> above the band).
                      <br /><br />
                      Previous week’s close was <span className="font-medium">₹{selectedStock.previousWeeklyClose}</span> (below or at the prior Upper Band of <span className="font-medium">₹{selectedStock.previousUpperBand}</span>).
                      This is a <span className="text-emerald-400">new cross</span> on the most recent weekly candle.
                      {selectedStock.volume.isSpike && " Combined with a strong volume spike — this is a high-conviction breakout."}
                    </>
                  ) : selectedStock.hasCrossedUpper ? (
                    <>
                      This stock is currently trading above its Upper Bollinger Band, but it did <span className="text-amber-400">not freshly cross</span> on the most recent weekly candle (it was already above in the prior week).
                    </>
                  ) : (
                    "No fresh upper band cross on the latest weekly candle."
                  )}
                </div>
              </div>

              <div className="border-t border-white/10 bg-black/30 px-7 py-3.5 flex justify-end">
                <button onClick={() => setSelectedStock(null)} className="px-6 py-2 rounded-xl text-sm font-medium border border-white/10 hover:bg-white/5">
                  CLOSE
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
