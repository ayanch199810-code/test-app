# TestExch – betting UI demo (testing only)

A **demo/test** front-end (Vite + React + TypeScript) showing cricket odds from [OddsPapi](https://oddspapi.io/en/docs). **Bets are simulated** locally (demo balance, in-memory). No real money, no real bookmaker integration. Not for production use.

## Setup
```bash
npm install
cp .env.example .env   # set ODDSPAPI_API_KEY in .env
npm start              # http://localhost:3000 (Express + Vite dev middleware)
```
Production-style: `npm run serve` (builds, then serves `dist` with the proxy).

## Security
The API key is read from `ODDSPAPI_API_KEY` in a git-ignored `.env` and is injected only by the server proxy (`server/index.js`). The browser only calls `/api/odds`; the key is never in client code. Never commit `.env`; if a key was shared in chat, rotate it.

## Data
- Match Odds back/lay cells are derived from OddsPapi prices (polled every 8s). Loading and error states are shown; on failure mock data is displayed.
- Bookmaker and Fancy markets are **mock data** in `src/mock/`.
- Response parsing in `server/index.js` is defensive; adjust to the exact OddsPapi response shape if needed.
