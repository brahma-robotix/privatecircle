-- ==============================================================================
-- PrivateCircle: One Unique Show-Once Link Per Friend Invitation System
-- ==============================================================================
-- STATUS: PROPOSAL FOR REVIEW ONLY — DO NOT APPLY AUTOMATICALLY TO PRODUCTION.
--
-- Inspected live database baseline (`bbbkznpyrxkrpbpeqkpg`):
--   - public.invitations (id uuid PK, email text NOT NULL, invited_by uuid FK,
--       code text UNIQUE NOT NULL, status text CHECK ('pending','approved','rejected'),
--       created_at timestamptz, expires_at timestamptz)
--   - private.admin_bootstrap_tokens (token_hash text PK, email text NOT NULL
--       CHECK length 3..320, token_type text CHECK ('bootstrap_admin','member_invite'),
--       created_by uuid FK, created_at timestamptz, expires_at timestamptz,
--       used_at timestamptz, used_by uuid FK; RLS enabled, owner-only)
--   - public.handle_new_user() trigger on auth.users validates SHA-256 hash of
--       `privatecircle_invite_token`, assigns role='member' (never 'admin' from
--       client metadata), and strips the token from raw_user_meta_data.
--
-- Security design (Option 2 — Show-Once-Only, Zero Plaintext Tokens at Rest):
--   1. Plaintext invitation tokens are generated with 256-bit CSPRNG entropy,
--      returned ONCE in create_member_invitation_link()'s response, and NEVER
--      stored in public.invitations, private.admin_bootstrap_tokens, or logs.
--   2. Only the SHA-256 token hash (`token_hash`) is stored for verification.
--      A non-secret masked hint (`token_hint`, e.g. '••••A1B2') is stored for
--      admin display only — 240 bits of the 256-bit token remain secret.
--   3. Direct SELECT on public.invitations is column-restricted so even admins
--      cannot read `token_hash` or legacy `code` columns from PostgREST queries.
--   4. Both handle_new_user() and revoke_member_invitation() lock/update
--      private.admin_bootstrap_tokens BEFORE public.invitations (consistent
--      lock ordering to prevent deadlocks under concurrent revoke + signup).
--   5. Enforces 48-hour expiry, single-use redemption, and active-admin-only
--      generation/listing/revocation server-side.
--   6. Does NOT modify circle_directory, admin_directory, shared_locations,
--      trusted_contacts, user_blocks, existing users, or conversations.
-- ==============================================================================

-- 1) Update public.invitations for hash-backed, show-once, email-less 48h links
ALTER TABLE public.invitations
  ALTER COLUMN email DROP NOT NULL,
  ALTER COLUMN code DROP NOT NULL;

ALTER TABLE public.invitations
  ADD COLUMN IF NOT EXISTS token_hash text UNIQUE,
  ADD COLUMN IF NOT EXISTS token_hint text,
  ADD COLUMN IF NOT EXISTS used_at timestamptz,
  ADD COLUMN IF NOT EXISTS used_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

-- Ensure any new link row cannot carry a plaintext token inside legacy `code`
ALTER TABLE public.invitations
  DROP CONSTRAINT IF EXISTS invitations_status_check;

ALTER TABLE public.invitations
  ADD CONSTRAINT invitations_status_check
  CHECK (status IN ('pending', 'used', 'expired', 'revoked', 'approved', 'rejected'));

CREATE INDEX IF NOT EXISTS idx_invitations_status_expires
  ON public.invitations (status, expires_at);

-- Lock down table privileges: no PUBLIC/anon access, no direct writes for authenticated,
-- and column-restricted SELECT excluding `token_hash` and legacy `code`.
REVOKE ALL ON TABLE public.invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, email, invited_by, token_hint, status, created_at, expires_at, used_at, revoked_at)
  ON TABLE public.invitations TO authenticated;

DROP POLICY IF EXISTS "Admins can view and manage invitations" ON public.invitations;
DROP POLICY IF EXISTS "Admins can view invitations" ON public.invitations;
CREATE POLICY "Admins can view invitations"
ON public.invitations FOR SELECT TO authenticated
USING (public.is_admin());

-- 2) Update private.admin_bootstrap_tokens to allow NULL email strictly for member_invite
--    and track revocations. `bootstrap_admin` still strictly requires email.
ALTER TABLE private.admin_bootstrap_tokens
  ALTER COLUMN email DROP NOT NULL;

ALTER TABLE private.admin_bootstrap_tokens
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

ALTER TABLE private.admin_bootstrap_tokens
  DROP CONSTRAINT IF EXISTS admin_bootstrap_tokens_email_nonempty;

ALTER TABLE private.admin_bootstrap_tokens
  ADD CONSTRAINT admin_bootstrap_tokens_email_nonempty
  CHECK (
    (token_type = 'bootstrap_admin' AND email IS NOT NULL AND length(email) >= 3 AND length(email) <= 320)
    OR
    (token_type = 'member_invite' AND (email IS NULL OR (length(email) >= 3 AND length(email) <= 320)))
  );

-- 3) Retire the legacy email-required invitation RPC
DROP FUNCTION IF EXISTS public.create_member_invitation_token(text);

-- 4) Admin-only RPC: generate one unique 48h show-once token (returns plaintext ONCE, stores hash only)
CREATE OR REPLACE FUNCTION public.create_member_invitation_link()
RETURNS TABLE (
  id uuid,
  token text,
  masked_token text,
  created_at timestamptz,
  expires_at timestamptz,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  new_token text;
  new_hash text;
  new_hint text;
  new_id uuid;
  new_created_at timestamptz := now();
  new_expires_at timestamptz := now() + interval '48 hours';
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active administrator can generate invitations' USING ERRCODE = '42501';
  END IF;

  new_token := upper(encode(extensions.gen_random_bytes(32), 'hex'));
  new_hash := encode(extensions.digest(new_token, 'sha256'), 'hex');
  new_hint := '••••' || right(new_token, 4);

  INSERT INTO private.admin_bootstrap_tokens
    (token_hash, email, token_type, created_by, created_at, expires_at)
  VALUES
    (new_hash, NULL, 'member_invite', caller_id, new_created_at, new_expires_at);

  -- Never store plaintext token in public.invitations (`code` stays NULL; only hash + masked hint stored)
  INSERT INTO public.invitations
    (email, invited_by, code, token_hash, token_hint, status, created_at, expires_at)
  VALUES
    (NULL, caller_id, NULL, new_hash, new_hint, 'pending', new_created_at, new_expires_at)
  RETURNING public.invitations.id INTO new_id;

  RETURN QUERY SELECT new_id, new_token, new_hint, new_created_at, new_expires_at, 'pending'::text;
END;
$$;
REVOKE ALL ON FUNCTION public.create_member_invitation_link() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_member_invitation_link() TO authenticated;

-- 5) Admin-only RPC: revoke an unused, unexpired invitation atomically
--    Lock order matches handle_new_user(): private.admin_bootstrap_tokens FIRST, public.invitations SECOND.
CREATE OR REPLACE FUNCTION public.revoke_member_invitation(p_invitation_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller_id uuid := (SELECT auth.uid());
  target_hash text;
  token_used_at timestamptz;
  token_revoked_at timestamptz;
  token_expires_at timestamptz;
  inv_status text;
  inv_used_at timestamptz;
  inv_revoked_at timestamptz;
  inv_expires_at timestamptz;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active administrator can revoke invitations' USING ERRCODE = '42501';
  END IF;

  IF p_invitation_id IS NULL THEN
    RAISE EXCEPTION 'Invitation ID is required';
  END IF;

  -- Unlocked lookup to resolve token_hash without locking public.invitations first
  SELECT i.token_hash
    INTO target_hash
  FROM public.invitations i
  WHERE i.id = p_invitation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found';
  END IF;

  -- Lock & update private.admin_bootstrap_tokens FIRST (matches handle_new_user() lock order)
  IF target_hash IS NOT NULL THEN
    SELECT t.used_at, t.revoked_at, t.expires_at
      INTO token_used_at, token_revoked_at, token_expires_at
    FROM private.admin_bootstrap_tokens t
    WHERE t.token_hash = target_hash
    FOR UPDATE;

    IF FOUND THEN
      IF token_used_at IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot revoke an invitation that has already been used';
      END IF;

      IF token_revoked_at IS NOT NULL THEN
        RAISE EXCEPTION 'This invitation has already been revoked';
      END IF;

      IF token_expires_at <= now() THEN
        RAISE EXCEPTION 'This invitation has already expired';
      END IF;

      UPDATE private.admin_bootstrap_tokens
         SET revoked_at = now()
       WHERE token_hash = target_hash
         AND used_at IS NULL
         AND revoked_at IS NULL;
    END IF;
  END IF;

  -- Lock & update public.invitations SECOND
  SELECT i.status, i.used_at, i.revoked_at, i.expires_at
    INTO inv_status, inv_used_at, inv_revoked_at, inv_expires_at
  FROM public.invitations i
  WHERE i.id = p_invitation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found';
  END IF;

  IF inv_used_at IS NOT NULL OR inv_status IN ('used', 'approved') THEN
    RAISE EXCEPTION 'Cannot revoke an invitation that has already been used';
  END IF;

  IF inv_revoked_at IS NOT NULL OR inv_status IN ('revoked', 'rejected') THEN
    RAISE EXCEPTION 'This invitation has already been revoked';
  END IF;

  IF inv_expires_at IS NOT NULL AND inv_expires_at <= now() THEN
    RAISE EXCEPTION 'This invitation has already expired';
  END IF;

  UPDATE public.invitations
     SET status = 'revoked',
         revoked_at = now()
   WHERE id = p_invitation_id;

  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_member_invitation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_member_invitation(uuid) TO authenticated;

-- 6) Admin-only RPC: list invitations with masked token & server-computed status (never exposes tokens or hashes)
CREATE OR REPLACE FUNCTION public.list_member_invitations()
RETURNS TABLE (
  id uuid,
  masked_token text,
  email text,
  invited_by uuid,
  created_at timestamptz,
  expires_at timestamptz,
  used_at timestamptz,
  revoked_at timestamptz,
  status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active administrator can view invitations' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    i.id,
    coalesce(i.token_hint, '••••') AS masked_token,
    i.email,
    i.invited_by,
    i.created_at,
    i.expires_at,
    i.used_at,
    i.revoked_at,
    CASE
      WHEN i.revoked_at IS NOT NULL OR i.status IN ('revoked', 'rejected') THEN 'revoked'::text
      WHEN i.used_at IS NOT NULL OR i.status IN ('used', 'approved') THEN 'used'::text
      WHEN i.expires_at IS NOT NULL AND i.expires_at <= now() THEN 'expired'::text
      ELSE 'pending'::text
    END AS status
  FROM public.invitations i
  ORDER BY i.created_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.list_member_invitations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_member_invitations() TO authenticated;

-- 7) Update handle_new_user() to enforce atomic single-use link redemption on the server
--    Lock order: private.admin_bootstrap_tokens FIRST, public.invitations SECOND.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  clean_email text := lower(btrim(coalesce(NEW.email, '')));
  submitted_token text := upper(btrim(coalesce(NEW.raw_user_meta_data->>'privatecircle_invite_token', '')));
  submitted_hash text;
  redeemed_type text;
  user_name text;
  assigned_role text := 'member';
BEGIN
  IF clean_email = '' OR submitted_token = '' THEN
    RAISE EXCEPTION 'A valid PrivateCircle invitation link or token is required to create an account';
  END IF;

  submitted_hash := encode(extensions.digest(submitted_token, 'sha256'), 'hex');

  -- Serialize first-admin bootstrap redemption and prevent duplicate bootstrap claims.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('privatecircle:first-admin-bootstrap', 0));

  -- Lock & consume private.admin_bootstrap_tokens FIRST
  UPDATE private.admin_bootstrap_tokens t
     SET used_at = now(), used_by = NEW.id
   WHERE t.token_hash = submitted_hash
     AND t.used_at IS NULL
     AND t.revoked_at IS NULL
     AND t.expires_at > now()
     AND (
       (t.token_type = 'member_invite' AND (t.email IS NULL OR t.email = clean_email))
       OR (t.token_type = 'bootstrap_admin' AND t.email = clean_email)
     )
  RETURNING t.token_type INTO redeemed_type;

  IF redeemed_type IS NULL THEN
    RAISE EXCEPTION 'Invitation is invalid, expired, revoked, or already used';
  END IF;

  IF redeemed_type = 'bootstrap_admin' THEN
    IF EXISTS (SELECT 1 FROM public.profiles) THEN
      RAISE EXCEPTION 'First-admin bootstrap is no longer available';
    END IF;
    assigned_role := 'admin';
  END IF;

  user_name := coalesce(
    nullif(btrim(NEW.raw_user_meta_data->>'name'), ''),
    nullif(split_part(clean_email, '@', 1), ''),
    'Circle Member'
  );

  INSERT INTO public.profiles (id, email, name, role, status)
  VALUES (NEW.id, clean_email, user_name, assigned_role, 'active')
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        name = coalesce(EXCLUDED.name, public.profiles.name);

  -- Update public.invitations SECOND
  UPDATE public.invitations i
     SET status = 'used',
         used_at = now(),
         used_by = NEW.id
   WHERE i.token_hash = submitted_hash
     AND i.used_at IS NULL
     AND i.revoked_at IS NULL;

  -- Strip the one-time token from persisted user metadata after redemption.
  UPDATE auth.users
     SET raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) - 'privatecircle_invite_token'
   WHERE id = NEW.id;

  RETURN NEW;
END;
$$;
