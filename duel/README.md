# ChickJack Duel

Independent head-to-head "game of chicken" built as a subproject of this repository. The existing root application is not changed.

## Deploy as a separate Render service

Create a new Render Web Service from this repository and use the settings in `render.yaml`. The blueprint uses `rootDir: duel`, so it runs only this application.

Set:
- `DATABASE_URL`: a PostgreSQL connection string (Neon works).
- `SESSION_SECRET`: a long random secret (Render can generate this).

The app listens on `PORT`, serves its UI at `/duel`, WebSocket at `/duel/ws`, and health check at `/health`.

## Rules

Two players alternate turns and may Draw or Hold. Aces count as 1 or 11, face cards as 10. Going over 21 loses immediately; reaching exactly 21 wins immediately. When both players hold, the closest total to 21 wins; equal totals are a draw. The server owns the shuffled six-deck shoe, card draws, turn state, and settlement.

The current match stake is 50 play-chips per player. There is no cash-out or real-money wagering.

## Accounts and chips

Accounts, password hashes, sessions, balances, match stats, and leaderboard are stored in the separate `duel_*` PostgreSQL tables.

## Rewarded ads

The endpoint is intentionally disabled until a real rewarded-ad provider can verify completion server-side. The client must never award chips based on a client-supplied "completed" flag. Configure a provider and signed SSV callback before enabling rewards. The current UI exposes the reward area but cannot award chips.

## Notes

- Private rooms are created with a five-character invite code.
- Quick match pairs online players in the queue.
- Lobby and match state are in process memory; a server restart clears active matches but not accounts, balances, or leaderboard.
- This is a play-chip game, not a gambling service.
