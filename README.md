# blackJ Online — deployment guide

This project adds a server-authoritative, turn-based multiplayer mode to the existing blackJ browser game.

## What's included

- `index.html` — the existing local game plus an **Online multiplayer** panel.
- `server.js` — Node.js + WebSocket server. It owns the online shoe, card dealing, turns, legal actions and settlement.
- PostgreSQL persistence for accounts, bankrolls, wins/losses/pushes and net results.
- `render.yaml` — free Render web-service blueprint. The database is hosted separately on Neon because Render's free Postgres expires after 30 days.

Online rooms support 2–6 human players, private five-character room codes, accounts, login, shared dealer, hit, stand, double, split up to four hands, late surrender and a persistent bankroll leaderboard. The dealer stands on all 17s. The online mode is deliberately separate from the existing local AI table: AI seats, insurance, auto-play and local shoe-count settings are not currently available online.

## 1. Create the persistent database on Neon

1. Open <https://neon.com/> and create a free project.
2. Choose a region close to most players.
3. In the Neon dashboard, open **Connect** and copy the PostgreSQL connection string. It should begin with `postgresql://`.
4. Keep the connection string private. Do not put it in `index.html` or commit it to GitHub.

The server creates its two tables automatically on first startup. Neon free-tier limits can change; check its current plan details before relying on it for long-term storage.

## 2. Put the project on GitHub

1. Create a new repository, for example `blackj-online`.
2. Extract this project ZIP.
3. Upload the *contents* of the `blackJ-online` folder to the repository root (so `package.json`, `server.js`, `index.html` and `render.yaml` are at the top level).
4. Commit the files. Do not upload `.env`, database credentials or passwords.

## 3. Deploy the server on Render

1. Open <https://render.com/> and sign up / sign in.
2. Choose **New → Blueprint** (or create a **Web Service** from your GitHub repository).
3. Select the `blackj-online` repository. Render detects `render.yaml`.
4. When prompted, provide `DATABASE_URL`: paste the Neon connection string.
5. Let Render generate `SESSION_SECRET` automatically. If creating the service manually, add a long random secret (at least 32 random bytes).
6. Deploy. The first build runs `npm install`, then `npm start`.
7. Wait for the service to become **Live**. Open its `https://...onrender.com` address.

The web page and `/ws` WebSocket endpoint are served by the same service. HTTPS pages automatically use secure `wss://` connections.

## 4. Play together

1. Open the Render URL on each player's device.
2. Each player creates an account (unique username, password at least 8 characters) or logs in.
3. One player chooses **Create room** and shares the five-character room code.
4. Other players enter the code and choose **Join room**.
5. Each player sets a bet. The room host presses **Deal round** once at least two players are seated and everyone has a valid bet.
6. Players act in turn. The server deals and settles the hand. Bankrolls and statistics are saved in PostgreSQL.

## 5. Free-hosting caveats

- Render's free web service spins down after 15 minutes without inbound traffic. Waking it can take around a minute. The first connection after inactivity may therefore be slow.
- Free Render services can restart. Active rooms live in server memory and are lost if the service restarts; completed bankrolls and statistics remain in Neon.
- The Neon database is the persistent store. Do not replace it with a free Render Postgres database for permanent scores: Render documents that its free Postgres instances expire after 30 days.
- This is a hobby-game deployment, not a production gambling platform. There is no payment system or real-money wagering.

## Security and fairness model

The browser sends only player intent (bet/action). The server owns the shoe, draws, dealer hole card, turn order, bankroll deductions and settlement. It sends the dealer hole card as a hidden placeholder until the dealer reveal. Passwords are bcrypt-hashed; session tokens are stored as HMAC hashes in PostgreSQL. Never expose `DATABASE_URL` or `SESSION_SECRET` to clients.

For a public launch, add email verification / account recovery, rate limiting, moderation, stronger session/device management, automated tests and monitoring. Do not use this hobby deployment to store real-money balances.
