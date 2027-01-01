-- ==============================================================================
-- PrivateCircle: Minimal Schema Proposal for Trusted Contacts & User Blocking
-- ==============================================================================
-- STATUS: SEPARATE PROPOSAL FOR REVIEW ONLY — DO NOT APPLY AUTOMATICALLY.
--
-- Why this separate migration is needed:
--   The existing database schema only models pre-signup registration invites
--   (`public.invitations`), 1:1 couple pairing (`public.couple_connections` with
--   statuses 'pending','connected','rejected','revoked'), and single-partner FKs
--   (`public.profiles.partner_id`). It has NO table to represent:
--     1. Multi-person accepted `trusted_contacts` (mutual contact approval)
--     2. Bidirectional blocking (`user_blocks`)
--
-- Apply only after reviewing and after `17-sync-live-views-and-invitations.sql`.
-- ==============================================================================

-- 1) Bidirectional blocking table (takes precedence over every connection type)
CREATE TABLE IF NOT EXISTS public.user_blocks (
  blocker_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON public.user_blocks(blocked_id);

ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_blocks FROM PUBLIC, anon;
GRANT SELECT, INSERT, DELETE ON TABLE public.user_blocks TO authenticated;

DROP POLICY IF EXISTS "Users can view own block actions" ON public.user_blocks;
CREATE POLICY "Users can view own block actions"
ON public.user_blocks FOR SELECT TO authenticated
USING (public.is_active_user() AND blocker_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Users can block other users" ON public.user_blocks;
CREATE POLICY "Users can block other users"
ON public.user_blocks FOR INSERT TO authenticated
WITH CHECK (public.is_active_user() AND blocker_id = (SELECT auth.uid()) AND blocker_id <> blocked_id);

DROP POLICY IF EXISTS "Users can unblock users they blocked" ON public.user_blocks;
CREATE POLICY "Users can unblock users they blocked"
ON public.user_blocks FOR DELETE TO authenticated
USING (public.is_active_user() AND blocker_id = (SELECT auth.uid()));

-- 2) Mutual trusted-contacts table (strictly recipient-accepted)
CREATE TABLE IF NOT EXISTS public.trusted_contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (requester_id <> recipient_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_trusted_contacts_unique_pair
ON public.trusted_contacts (LEAST(requester_id, recipient_id), GREATEST(requester_id, recipient_id));

CREATE INDEX IF NOT EXISTS idx_trusted_contacts_recipient_status
ON public.trusted_contacts (recipient_id, status);

ALTER TABLE public.trusted_contacts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.trusted_contacts FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.trusted_contacts TO authenticated;

DROP POLICY IF EXISTS "Participants can view their trusted contact requests" ON public.trusted_contacts;
CREATE POLICY "Participants can view their trusted contact requests"
ON public.trusted_contacts FOR SELECT TO authenticated
USING (
  public.is_active_user()
  AND (requester_id = (SELECT auth.uid()) OR recipient_id = (SELECT auth.uid()))
  AND NOT EXISTS (
    SELECT 1 FROM public.user_blocks b
    WHERE (b.blocker_id = requester_id AND b.blocked_id = recipient_id)
       OR (b.blocker_id = recipient_id AND b.blocked_id = requester_id)
  )
);

DROP POLICY IF EXISTS "Active users can send pending trusted contact requests" ON public.trusted_contacts;
CREATE POLICY "Active users can send pending trusted contact requests"
ON public.trusted_contacts FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND requester_id = (SELECT auth.uid())
  AND requester_id <> recipient_id
  AND status = 'pending'
  AND accepted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.user_blocks b
    WHERE (b.blocker_id = requester_id AND b.blocked_id = recipient_id)
       OR (b.blocker_id = recipient_id AND b.blocked_id = requester_id)
  )
);

-- Only the recipient may accept or reject a pending request (requester cannot self-accept).
DROP POLICY IF EXISTS "Recipients can respond to trusted contact requests" ON public.trusted_contacts;
CREATE POLICY "Recipients can respond to trusted contact requests"
ON public.trusted_contacts FOR UPDATE TO authenticated
USING (
  public.is_active_user()
  AND recipient_id = (SELECT auth.uid())
  AND status = 'pending'
  AND NOT EXISTS (
    SELECT 1 FROM public.user_blocks b
    WHERE (b.blocker_id = requester_id AND b.blocked_id = recipient_id)
       OR (b.blocker_id = recipient_id AND b.blocked_id = requester_id)
  )
)
WITH CHECK (
  public.is_active_user()
  AND recipient_id = (SELECT auth.uid())
  AND status IN ('accepted', 'rejected')
);

DROP POLICY IF EXISTS "Participants can remove non-blocked trusted contact links" ON public.trusted_contacts;
CREATE POLICY "Participants can remove non-blocked trusted contact links"
ON public.trusted_contacts FOR DELETE TO authenticated
USING (
  public.is_active_user()
  AND (requester_id = (SELECT auth.uid()) OR recipient_id = (SELECT auth.uid()))
);

-- 3) Updated views incorporating accepted trusted contacts AND bidirectional block exclusion
CREATE OR REPLACE VIEW public.circle_directory
WITH (security_barrier = true)
AS
SELECT
  p.id,
  p.name,
  p.avatar_bg,
  p.bio,
  p.created_at
FROM public.profiles p
WHERE public.is_active_user()
  AND p.status = 'active'
  AND (
    p.id = (SELECT auth.uid())
    OR (
      NOT EXISTS (
        SELECT 1
        FROM public.user_blocks b
        WHERE (b.blocker_id = (SELECT auth.uid()) AND b.blocked_id = p.id)
           OR (b.blocker_id = p.id AND b.blocked_id = (SELECT auth.uid()))
      )
      AND (
        EXISTS (
          SELECT 1
          FROM public.couple_connections cc
          WHERE cc.status = 'connected'
            AND cc.user1_id IS NOT NULL
            AND cc.user2_id IS NOT NULL
            AND cc.user1_id <> cc.user2_id
            AND (
              (cc.user1_id = (SELECT auth.uid()) AND cc.user2_id = p.id)
              OR (cc.user2_id = (SELECT auth.uid()) AND cc.user1_id = p.id)
            )
        )
        OR EXISTS (
          SELECT 1
          FROM public.trusted_contacts tc
          WHERE tc.status = 'accepted'
            AND (
              (tc.requester_id = (SELECT auth.uid()) AND tc.recipient_id = p.id)
              OR (tc.recipient_id = (SELECT auth.uid()) AND tc.requester_id = p.id)
            )
        )
        OR (
          EXISTS (
            SELECT 1
            FROM public.profiles me
            WHERE me.id = (SELECT auth.uid())
              AND me.status = 'active'
              AND me.partner_id = p.id
              AND p.partner_id = me.id
          )
          AND NOT EXISTS (
            SELECT 1
            FROM public.couple_connections cc_deny
            WHERE cc_deny.status IN ('rejected', 'revoked')
              AND cc_deny.user1_id IS NOT NULL
              AND cc_deny.user2_id IS NOT NULL
              AND (
                (cc_deny.user1_id = (SELECT auth.uid()) AND cc_deny.user2_id = p.id)
                OR (cc_deny.user2_id = (SELECT auth.uid()) AND cc_deny.user1_id = p.id)
              )
          )
        )
      )
    )
  );

REVOKE ALL ON TABLE public.circle_directory FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.circle_directory TO authenticated;

CREATE OR REPLACE VIEW public.shared_locations
WITH (security_barrier = true)
AS
SELECT
  p.id,
  p.name,
  p.avatar_bg,
  p.location_settings
FROM public.profiles p
WHERE public.is_active_user()
  AND p.status = 'active'
  AND (
    p.id = (SELECT auth.uid())
    OR (
      p.location_settings->>'enabled' = 'true'
      AND NOT EXISTS (
        SELECT 1
        FROM public.user_blocks b
        WHERE (b.blocker_id = (SELECT auth.uid()) AND b.blocked_id = p.id)
           OR (b.blocker_id = p.id AND b.blocked_id = (SELECT auth.uid()))
      )
      AND (
        (
          p.location_settings->>'audience' IN ('partner', 'partner_and_admin')
          AND (
            EXISTS (
              SELECT 1
              FROM public.couple_connections cc
              WHERE cc.status = 'connected'
                AND cc.user1_id IS NOT NULL
                AND cc.user2_id IS NOT NULL
                AND cc.user1_id <> cc.user2_id
                AND (
                  (cc.user1_id = (SELECT auth.uid()) AND cc.user2_id = p.id)
                  OR (cc.user2_id = (SELECT auth.uid()) AND cc.user1_id = p.id)
                )
            )
            OR (
              EXISTS (
                SELECT 1
                FROM public.profiles me
                WHERE me.id = (SELECT auth.uid())
                  AND me.status = 'active'
                  AND me.partner_id = p.id
                  AND p.partner_id = me.id
              )
              AND NOT EXISTS (
                SELECT 1
                FROM public.couple_connections cc_deny
                WHERE cc_deny.status IN ('rejected', 'revoked')
                  AND cc_deny.user1_id IS NOT NULL
                  AND cc_deny.user2_id IS NOT NULL
                  AND (
                    (cc_deny.user1_id = (SELECT auth.uid()) AND cc_deny.user2_id = p.id)
                    OR (cc_deny.user2_id = (SELECT auth.uid()) AND cc_deny.user1_id = p.id)
                  )
              )
            )
          )
        )
        OR (
          p.location_settings->>'audience' = 'partner_and_admin'
          AND public.is_admin()
        )
      )
    )
  );

REVOKE ALL ON TABLE public.shared_locations FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.shared_locations TO authenticated;
