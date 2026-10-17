# Cricket Betting Test App (simulated)

Demo app with a Dreamexch-style UI. **Bets are simulated** with a virtual balance stored in your browser. No real money.

## Setup
```bash
npm install
cp .env.example .env   # put your OddsPapi key in .env
npm start              # http://localhost:3000
```

The API key is read from `ODDSPAPI_API_KEY` and used only on the server. If it is missing or the API call fails, the app falls back to mock data.

**Security:** an API key was pasted in plain chat, so rotate it in your OddsPapi dashboard. Never commit `.env`.

OddsPapi base URL and endpoint paths are configurable in `.env` (see `.env.example`); check https://oddspapi.io/en/docs and adjust `server/index.js` mapping if the response shape differs.
