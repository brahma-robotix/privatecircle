-- ==============================================================================
-- PrivateCircle: Corrective Sync Migration (Connection-Scoped Directory Views)
-- ==============================================================================
-- STATUS: PROPOSAL FOR REVIEW ONLY — DO NOT APPLY AUTOMATICALLY WITHOUT REVIEW.
--
-- Scope (Strictly Uses Existing Database Tables — No New Tables Invented):
--   Existing live tables inspected on Supabase:
--     - public.profiles (id, email, name, role, status, avatar_bg, bio,
--         partner_id, relationship_start_date, location_settings,
--         privacy_settings, created_at, updated_at)
--     - public.couple_connections (id, user1_id, user2_id, invite_code,
--         status IN ('pending','connected','rejected','revoked'),
--         expires_at, connected_at, created_at, updated_at)
--     - public.invitations (pre-signup registration invites; NEVER treated as
--         accepted peer connections)
--
-- Schema Gap Notice:
--   The existing database schema has NO `trusted_contacts` table and NO
--   `user_blocks` / `'blocked'` status. To support general peer trusted contacts
--   and bidirectional blocking without changing `17`, review and apply the
--   separate minimal schema proposal `18-proposed-trusted-contacts-and-blocks.sql`.
-- ==============================================================================

-- 1) Remove obsolete pre-refactor RPCs if they exist in an older environment.
--    Does NOT drop or overwrite live `create_member_invitation_token` or
--    `admin_set_profile_access`.
DROP FUNCTION IF EXISTS public.verify_invitation_code(text, text);
DROP FUNCTION IF EXISTS public.verify_invitation_code(text);
DROP FUNCTION IF EXISTS public.admin_update_profile_access(uuid, text, text);

-- 2) Tighten table-level anon access on couple_connections (preserving authenticated RLS)
REVOKE ALL ON TABLE public.couple_connections FROM PUBLIC, anon;

-- 3) Shared active-account helper required by views and policies
CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.status = 'active'
  );
$$;
REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated;

-- 4) Connection-scoped peer directory (self + approved mutual connections only)
--    Required columns: id, name, avatar_bg, bio, created_at
--    Excluded private fields: email, role, status, partner_id,
--      relationship_start_date, location_settings, privacy_settings
--
--    Included:
--      - Self (when caller is active)
--      - Active users with an approved `public.couple_connections` row
--        (`status = 'connected'`, non-null distinct `user1_id` & `user2_id`)
--      - Active users with mutually confirmed `profiles.partner_id`
--        (`me.partner_id = p.id AND p.partner_id = me.id`) when not
--        contradicted by a `rejected` or `revoked` `couple_connections` link
--
--    Excluded:
--      - Unrelated registered members
--      - Pending `couple_connections` (`status = 'pending'`)
--      - Rejected or revoked `couple_connections` (`status IN ('rejected','revoked')`)
--      - Pending/approved signup records in `public.invitations`
--      - Suspended or inactive users (`p.status <> 'active'` or inactive caller)
--      - One-way (unconfirmed) `partner_id` references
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
    OR EXISTS (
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
  );

REVOKE ALL ON TABLE public.circle_directory FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.circle_directory TO authenticated;

-- 5) Administrator directory view for active admins only (no location or privacy JSON)
--    Required columns: id, email, name, role, status, avatar_bg, bio, created_at
CREATE OR REPLACE VIEW public.admin_directory
WITH (security_barrier = true)
AS
SELECT
  id,
  email,
  name,
  role,
  status,
  avatar_bg,
  bio,
  created_at
FROM public.profiles
WHERE public.is_admin();

REVOKE ALL ON TABLE public.admin_directory FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.admin_directory TO authenticated;

-- 6) Consent-filtered location view (admins cannot bypass explicit user consent)
--    Required columns: id, name, avatar_bg, location_settings
--    Excluded: email, role, status, privacy_settings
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
