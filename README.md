# TestExch – betting UI demo (testing only)

A **demo/test** front-end (Vite + React + TypeScript) showing cricket odds from [OddsPapi](https://oddspapi.io/en/docs). **Bets are simulated** locally (demo balance, in-memory). No real money, no real bookmaker integration. Not for production use.

## Setup
```bash
npm install
cp .env.example .env   # set ODDSPAPI_API_KEY in .env
npm start              # http://localhost:3000 (Express + Vite dev middleware)
```
Production-style: `npm run serve` (builds, then serves `dist` with the proxy).

## Accounts and admin
- Configure `ADMIN_USERNAME` and a unique `ADMIN_PASSWORD` (12+ characters) in `.env` **before the first start** to bootstrap the one administrator. If the account name is already taken by a normal account, choose another admin username or remove the local database before first-time setup.
- Players can register and sign in; passwords are stored as salted scrypt hashes, never as plain text. Sessions use an HttpOnly, SameSite cookie.
- Accounts, virtual-credit balances, game rounds, and an admin-audited credit ledger are persisted in SQLite at `data/aviator.sqlite` by default. `DATABASE_PATH` can point to another persistent location. Keep this database private and backed up; do not commit it.
- The admin dashboard can add, subtract, or set a player's demo credits, inspect credit history, and suspend/reactivate user accounts.
- Game stakes, crash results, cash-outs, and balances are processed by the backend. The UI only animates the server-started round; refreshing or signing out does not reset a balance.
- This remains a **play-credit demo**. Credits are virtual, have no cash value, and cannot be purchased, transferred, or withdrawn.

## Security
The API key is read from `ODDSPAPI_API_KEY` in a git-ignored `.env` and is injected only by the server proxy (`server/index.js`). The browser only calls `/api/odds`; the key is never in client code. Never commit `.env`; if a key was shared in chat, rotate it.
Store the local SQLite database only on a trusted host with persistent disk storage. Set a strong unique admin password and serve production behind HTTPS. The default local single-process SQLite setup is intended for a demo, not a public multi-instance service.

## Data
- Match Odds back/lay cells are derived from OddsPapi prices (polled every 8s). Loading and error states are shown; on failure mock data is displayed.
- Bookmaker and Fancy markets are **mock data** in `src/mock/`.
- Response parsing in `server/index.js` is defensive; adjust to the exact OddsPapi response shape if needed.
