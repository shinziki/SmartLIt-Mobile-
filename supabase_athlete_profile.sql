-- ==============================================================================
-- SmartAthlete: Athlete profile (team, position, height, weight) and injury history
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_face_verification.sql first (for sa_is_coach). Safe to run more than once.
--
-- Injury history is OPTIONAL and needs the athlete's consent (RA 10173). The athlete
-- turns sharing on in the app; until then coaches cannot read the entries. Turning it off
-- hides them from coaches again. Entries are only ever written by the athlete.
-- ==============================================================================

-- ── 1. Profile columns ──
-- team:     team assignment, set by the coach (e.g. "Men's Varsity")
-- position: playing position, set by the athlete (e.g. "Point Guard")
ALTER TABLE public.tbl_athletes ADD COLUMN IF NOT EXISTS team TEXT;
ALTER TABLE public.tbl_athletes ADD COLUMN IF NOT EXISTS position TEXT;
ALTER TABLE public.tbl_athletes ADD COLUMN IF NOT EXISTS height_cm NUMERIC(5, 1)
    CHECK (height_cm IS NULL OR height_cm BETWEEN 100 AND 250);
ALTER TABLE public.tbl_athletes ADD COLUMN IF NOT EXISTS weight_kg NUMERIC(5, 1)
    CHECK (weight_kg IS NULL OR weight_kg BETWEEN 25 AND 250);

-- Injury-history sharing consent
ALTER TABLE public.tbl_athletes ADD COLUMN IF NOT EXISTS injury_consent BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.tbl_athletes ADD COLUMN IF NOT EXISTS injury_consent_at TIMESTAMPTZ;

-- ── 2. Injury history ──
CREATE TABLE IF NOT EXISTS public.tbl_athlete_injuries (
    id          BIGSERIAL PRIMARY KEY,
    athlete_id  BIGINT NOT NULL REFERENCES public.tbl_athletes(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    injury      TEXT NOT NULL,             -- e.g. "Ankle sprain"
    body_part   TEXT,                      -- e.g. "Left ankle"
    injured_on  DATE,
    status      TEXT NOT NULL DEFAULT 'recovered'
                CHECK (status IN ('recovering', 'recovered')),
    notes       TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_injuries_athlete ON public.tbl_athlete_injuries (athlete_id);

ALTER TABLE public.tbl_athlete_injuries ENABLE ROW LEVEL SECURITY;

-- The athlete manages their own entries
DROP POLICY IF EXISTS "injuries_own_all" ON public.tbl_athlete_injuries;
CREATE POLICY "injuries_own_all" ON public.tbl_athlete_injuries
    FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

-- Coaching staff read them only while the athlete shares them
DROP POLICY IF EXISTS "injuries_staff_read" ON public.tbl_athlete_injuries;
CREATE POLICY "injuries_staff_read" ON public.tbl_athlete_injuries
    FOR SELECT TO authenticated
    USING (
      public.sa_is_coach()
      AND EXISTS (
        SELECT 1 FROM public.tbl_athletes a
        WHERE a.id = tbl_athlete_injuries.athlete_id AND a.injury_consent
      )
    );
