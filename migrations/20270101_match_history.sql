-- Persistent recent match history for JickJack.
CREATE TABLE IF NOT EXISTS public.duel_match_history (
 id bigserial PRIMARY KEY,match_id text NOT NULL UNIQUE,room_code text NOT NULL,match_mode text NOT NULL DEFAULT 'quickmatch',series_id text,series_round integer,series_score jsonb,series_winner_seat smallint,
 player_one_id bigint REFERENCES public.duel_users(id) ON DELETE SET NULL,player_two_id bigint REFERENCES public.duel_users(id) ON DELETE SET NULL,
 player_one_name text NOT NULL,player_two_name text NOT NULL,player_one_total integer NOT NULL,player_two_total integer NOT NULL,winner_seat smallint NOT NULL CHECK(winner_seat IN(0,1,2)),
 pot integer NOT NULL DEFAULT 0,delta_one integer NOT NULL DEFAULT 0,delta_two integer NOT NULL DEFAULT 0,reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS duel_match_history_player_one_created_idx ON public.duel_match_history(player_one_id,created_at DESC);
CREATE INDEX IF NOT EXISTS duel_match_history_player_two_created_idx ON public.duel_match_history(player_two_id,created_at DESC);
