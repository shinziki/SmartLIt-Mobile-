-- ==============================================================================
-- SmartAthlete: Privacy & data consent (RA 10173, Data Privacy Act of 2012)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_face_verification.sql first (for sa_is_coach). Safe to run more than once.
--
-- Before an athlete pairs a watch or records anything, the app shows what data is
-- collected and why, and asks for consent. Each accepted version is recorded here, so
-- the coach / school can show when and to what the athlete agreed. When the notice
-- changes (new CONSENT_VERSION in lib/privacyConsent.ts), athletes are asked again.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.tbl_privacy_consents (
    id                BIGSERIAL PRIMARY KEY,
    user_id           UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    athlete_id        BIGINT,
    version           TEXT NOT NULL,
    -- The athlete confirmed they are 18+, or that a parent / guardian also agreed
    adult_or_guardian BOOLEAN NOT NULL DEFAULT false,
    -- When the athlete tapped "I agree" (may be before upload when offline)
    accepted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    platform          TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_consent_user_version UNIQUE (user_id, version)
);

ALTER TABLE public.tbl_privacy_consents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "consents_own_insert" ON public.tbl_privacy_consents;
CREATE POLICY "consents_own_insert" ON public.tbl_privacy_consents
    FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

-- The athlete sees their own; coaches see everyone's (who agreed, and when)
DROP POLICY IF EXISTS "consents_read" ON public.tbl_privacy_consents;
CREATE POLICY "consents_read" ON public.tbl_privacy_consents
    FOR SELECT TO authenticated USING (user_id = auth.uid() OR public.sa_is_coach());

-- Coaches agree too (to the coach version of the notice). 'athlete' or 'coach'.
ALTER TABLE public.tbl_privacy_consents ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'athlete';
