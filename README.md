# BollySweep • NSE Weekly Bollinger Breakout Scanner

A powerful, beautiful Next.js dashboard that scans hundreds of NSE stocks and detects **fresh weekly Bollinger Band (50, 2) breakouts**.

## Features

- Scans 770+ NSE stocks (large + mid + small caps)
- Detects stocks that **just crossed above** the Upper Bollinger Band (50, 2) **on the latest weekly candle**
- Highlights stocks with **serious volume spikes** alongside the band breakout (High Conviction signals)
- Real-time data from **Yahoo Finance**
- Price filter: only shows stocks currently trading between ₹50 – ₹700
- Live progressive scanning with beautiful cards and detailed modal charts
- Fully sortable & filterable results table + CSV export
- Add custom symbols on the fly

## Tech Stack

- Next.js 16 (App Router + TypeScript)
- Tailwind CSS + Framer Motion + Recharts
- Yahoo Finance via `yahoo-finance2`
- Custom Bollinger Band (50,2) + Volume analysis in pure TypeScript

## Getting Started

```bash
# Install dependencies
npm install

# Run the development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

Click the big **"SCAN FOR FRESH BB BREAKOUTS"** button.

## How the Scanner Works

1. Fetches current prices + 2 years of weekly candles for all stocks in the universe.
2. Filters stocks trading between ₹50 and ₹700.
3. Calculates 50-period Bollinger Bands (2 standard deviations) on weekly closes.
4. Flags a stock only when:
   - Previous weekly close ≤ Previous Upper Band, **AND**
   - Latest weekly close > Current Upper Band
5. Also detects volume spikes (last week vs 20-week average).

## Environment

- Node.js 18+
- Works great on Linux, WSL, and macOS

## Deployment

You can easily deploy this to **Vercel** (recommended), Railway, or any Node.js hosting.

## Disclaimer

This is a **technical analysis scanner** for educational and research purposes only.  
It is **not financial advice**. Always do your own due diligence before trading.

## License

MIT

---

Made with ❤️ for the Indian stock market community.
