-- ==============================================================================
-- PrivateCircle Step 1 (Final Hardened): Direct Messaging, Storage, Contacts,
-- Location Scope, Realtime & Privacy
-- ==============================================================================
-- STATUS: PROPOSAL FOR REVIEW ONLY — DO NOT APPLY AUTOMATICALLY TO PRODUCTION.
--
-- Final privacy corrections on top of commit 639ada8:
--   1. Server-side storage object ownership triggers on `public.attachments`
--      and `public.memories` (`private.verify_attachment_object_ownership`,
--      `private.verify_memory_object_ownership`) prevent linking another user's
--      file path (or bypassing Storage RLS via Supabase object URLs).
--   2. Trusted-contact identity privacy: requesters CANNOT see recipient
--      profile info (or even UUID/row existence) on outgoing pending/rejected
--      requests — enforced in BOTH `list_my_trusted_contacts()` AND direct
--      `public.trusted_contacts` RLS (`SELECT`/`DELETE`), with direct `INSERT`
--      revoked from `authenticated`.
--   3. Attachment signed-URL exposure window reduced in frontend from 7 days
--      to 5 minutes (300s) with automatic renewal; blocking revokes future
--      issuance/renewal immediately (previously issued bearer URLs expire
--      naturally within <= 5 minutes).
--   4. `public.can_send_in_conversation(uuid)` enforces that removed trusted
--      contacts can NO LONGER send/edit messages, attach files, or react in
--      direct chats unless another authorized connection remains (connected
--      couple partner or active admin relationship).
--   5. Adds `public.conversation_participants` and `public.attachments` to
--      `supabase_realtime` so new conversations and attachments arrive live
--      without refreshing.
--   6. Fixes `public.shared_locations` so `partner` / `partner_and_admin`
--      sharing requires `couple_connections.status = 'connected'` ONLY —
--      ordinary `trusted_contacts` are strictly excluded.
--   7. Retains zero admin bypass into private chats/attachments/events,
--      column-level + trigger-guarded `messages` updates, and preview sync
--      on INSERT/UPDATE/DELETE of messages and INSERT/DELETE of attachments.
--   8. Scopes `public.memories` `visibility = 'group'` strictly to members of
--      `shared_conversation_id` (plus owner membership & unblocked check) so
--      group memories can NEVER leak to unrelated trusted contacts, and sets
--      the column default for `public.memories.visibility` from `'partner'`
--      to `'private'`.
-- ==============================================================================

-- 1) Ensure RLS is enabled on all affected tables
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trusted_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memories ENABLE ROW LEVEL SECURITY;

-- 2) Additive schema updates on public.conversations & public.memories
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS is_circle boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS direct_pair_key text;

ALTER TABLE public.memories
  ADD COLUMN IF NOT EXISTS shared_conversation_id uuid
  REFERENCES public.conversations(id) ON DELETE SET NULL;

-- Privacy-first default: matches live DB baseline ('partner') -> 'private'
ALTER TABLE public.memories
  ALTER COLUMN visibility SET DEFAULT 'private';

-- Backfill canonical pair key for any pre-existing 2-person direct conversations
WITH direct_pairs AS (
  SELECT
    cp.conversation_id,
    least(min(cp.user_id::text), max(cp.user_id::text))
      || ':' ||
    greatest(min(cp.user_id::text), max(cp.user_id::text)) AS pair_key
  FROM public.conversation_participants cp
  JOIN public.conversations c ON c.id = cp.conversation_id
  WHERE c.type = 'direct'
  GROUP BY cp.conversation_id
  HAVING count(*) = 2
)
UPDATE public.conversations c
   SET direct_pair_key = dp.pair_key
  FROM direct_pairs dp
 WHERE c.id = dp.conversation_id
   AND c.direct_pair_key IS NULL;

-- Pre-flight check: abort cleanly if duplicate direct pairs exist
DO $$
DECLARE
  v_dup_count int;
BEGIN
  SELECT count(*) INTO v_dup_count
  FROM (
    SELECT direct_pair_key
    FROM public.conversations
    WHERE type = 'direct' AND direct_pair_key IS NOT NULL
    GROUP BY direct_pair_key
    HAVING count(*) > 1
  ) dups;

  IF v_dup_count > 0 THEN
    RAISE EXCEPTION
      'Cannot create idx_conversations_unique_direct_pair: found % duplicate direct conversation pair(s). Merge or reconcile duplicates before applying.',
      v_dup_count;
  END IF;
END;
$$;

-- One direct conversation per unordered user pair (prevents duplicates)
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_unique_direct_pair
  ON public.conversations (direct_pair_key)
  WHERE type = 'direct' AND direct_pair_key IS NOT NULL;

-- At most ONE canonical global circle (`is_circle = true`);
-- unlimited independent group circles remain allowed with `is_circle = false`.
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_single_circle
  ON public.conversations ((true))
  WHERE type = 'group' AND is_circle = true;

-- 3) Tighten table and column privileges (remove PUBLIC/anon grants and excess writes)
REVOKE ALL ON TABLE public.conversations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.conversations TO authenticated;

REVOKE ALL ON TABLE public.conversation_participants FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.conversation_participants TO authenticated;

REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.messages TO authenticated;
GRANT UPDATE (text, is_edited, updated_at) ON TABLE public.messages TO authenticated;

REVOKE ALL ON TABLE public.attachments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.attachments TO authenticated;

REVOKE ALL ON TABLE public.message_reactions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.message_reactions TO authenticated;

-- Defense-in-depth on existing SECURITY DEFINER directory views (no PUBLIC/anon access)
REVOKE ALL ON TABLE public.admin_directory FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.admin_directory TO authenticated;
REVOKE ALL ON TABLE public.circle_directory FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.circle_directory TO authenticated;

-- Fix `public.shared_locations`: partner-only sharing MUST require an active
-- connected couple relationship, NOT an ordinary accepted trusted contact.
CREATE OR REPLACE VIEW public.shared_locations
WITH (security_barrier = true)
AS
  SELECT
    p.id,
    p.name,
    p.avatar_bg,
    jsonb_build_object(
      'enabled', p.location_settings -> 'enabled',
      'duration', p.location_settings -> 'duration',
      'audience', p.location_settings -> 'audience'
    ) AS location_settings
  FROM public.profiles p
  WHERE public.is_active_user()
    AND p.status = 'active'
    AND (
      p.id = (SELECT auth.uid())
      OR (
        (p.location_settings ->> 'enabled') = 'true'
        AND NOT public.is_blocked_either_way((SELECT auth.uid()), p.id)
        AND (
          (
            (p.location_settings ->> 'audience') IN ('partner', 'partner_and_admin')
            AND EXISTS (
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
          )
          OR (
            (p.location_settings ->> 'audience') = 'partner_and_admin'
            AND public.is_admin()
          )
        )
      )
    );
REVOKE ALL ON TABLE public.shared_locations FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.shared_locations TO authenticated;

-- Restrict direct `public.trusted_contacts` table access so outgoing pending
-- requests never leak recipient UUID/existence before mutual acceptance.
REVOKE ALL ON TABLE public.trusted_contacts FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON TABLE public.trusted_contacts TO authenticated;

-- 4) Helper functions for chat privacy (NO admin bypass into private chats)

-- Group-creator only (never direct conversations, never admin override)
CREATE OR REPLACE FUNCTION public.can_manage_conversation_participants(p_conversation_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.is_active_user()
     AND EXISTS (
       SELECT 1
       FROM public.conversations c
       WHERE c.id = p_conversation_id
         AND c.type = 'group'
         AND c.created_by = (SELECT auth.uid())
     );
$$;
REVOKE ALL ON FUNCTION public.can_manage_conversation_participants(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.can_manage_conversation_participants(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.is_conversation_participant(p_conversation_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT (SELECT auth.uid()) IS NOT NULL
     AND EXISTS (
       SELECT 1
       FROM public.conversation_participants cp
       WHERE cp.conversation_id = p_conversation_id
         AND cp.user_id = (SELECT auth.uid())
     );
$$;
REVOKE ALL ON FUNCTION public.is_conversation_participant(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.is_conversation_participant(uuid) TO authenticated;

-- True only when caller is a participant in a direct chat with a block either way
CREATE OR REPLACE FUNCTION public.is_direct_conversation_blocked(p_conversation_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.conversations c
    JOIN public.conversation_participants me
      ON me.conversation_id = c.id
     AND me.user_id = (SELECT auth.uid())
    JOIN public.conversation_participants other
      ON other.conversation_id = c.id
     AND other.user_id <> (SELECT auth.uid())
    JOIN public.user_blocks b
      ON (b.blocker_id = me.user_id AND b.blocked_id = other.user_id)
      OR (b.blocker_id = other.user_id AND b.blocked_id = me.user_id)
    WHERE c.id = p_conversation_id
      AND c.type = 'direct'
  );
$$;
REVOKE ALL ON FUNCTION public.is_direct_conversation_blocked(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.is_direct_conversation_blocked(uuid) TO authenticated;

-- Enforces active user, membership, no block, AND continued authorized relationship
-- (accepted trusted contact, connected couple partner, or active admin) for direct chats.
CREATE OR REPLACE FUNCTION public.can_send_in_conversation(p_conversation_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.is_active_user()
     AND public.is_conversation_participant(p_conversation_id)
     AND EXISTS (
       SELECT 1
       FROM public.conversations c
       WHERE c.id = p_conversation_id
         AND (
           c.type = 'group'
           OR (
             c.type = 'direct'
             AND NOT public.is_direct_conversation_blocked(c.id)
             AND EXISTS (
               SELECT 1
               FROM public.conversation_participants other
               JOIN public.profiles op ON op.id = other.user_id
               WHERE other.conversation_id = c.id
                 AND other.user_id <> (SELECT auth.uid())
                 AND op.status = 'active'
                 AND (
                   public.is_connected_peer(other.user_id)
                   OR public.is_admin()
                   OR op.role = 'admin'
                 )
             )
           )
         )
     );
$$;
REVOKE ALL ON FUNCTION public.can_send_in_conversation(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.can_send_in_conversation(uuid) TO authenticated;

-- 5) Explicitly drop ALL existing permissive policies on chat tables & install hardened replacements

-- public.conversations
DROP POLICY IF EXISTS "Users can view conversations they participate in" ON public.conversations;
DROP POLICY IF EXISTS "Users can create conversations" ON public.conversations;
DROP POLICY IF EXISTS "Users can create group conversations" ON public.conversations;

CREATE POLICY "Users can view conversations they participate in"
ON public.conversations FOR SELECT TO authenticated
USING (public.is_active_user() AND public.is_conversation_participant(id));

-- Direct conversations MUST be created via atomic RPCs below (prevents spoofing/duplicates)
CREATE POLICY "Users can create group conversations"
ON public.conversations FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND type = 'group'
  AND is_circle = false
  AND direct_pair_key IS NULL
  AND created_by = (SELECT auth.uid())
);

-- public.conversation_participants
DROP POLICY IF EXISTS "Participants can view conversation members" ON public.conversation_participants;
DROP POLICY IF EXISTS "Only conversation creators or admins can add participants" ON public.conversation_participants;
DROP POLICY IF EXISTS "Only group creators can add connected participants" ON public.conversation_participants;

CREATE POLICY "Participants can view conversation members"
ON public.conversation_participants FOR SELECT TO authenticated
USING (public.is_active_user() AND public.is_conversation_participant(conversation_id));

CREATE POLICY "Only group creators can add connected participants"
ON public.conversation_participants FOR INSERT TO authenticated
WITH CHECK (
  public.can_manage_conversation_participants(conversation_id)
  AND (
    user_id = (SELECT auth.uid())
    OR public.is_connected_peer(user_id)
  )
);

-- public.messages
DROP POLICY IF EXISTS "Participants can read messages" ON public.messages;
DROP POLICY IF EXISTS "Participants can send messages" ON public.messages;
DROP POLICY IF EXISTS "Senders can edit or delete own messages" ON public.messages;
DROP POLICY IF EXISTS "Senders can edit own messages" ON public.messages;
DROP POLICY IF EXISTS "Senders can delete own messages" ON public.messages;

CREATE POLICY "Participants can read messages"
ON public.messages FOR SELECT TO authenticated
USING (public.is_active_user() AND public.is_conversation_participant(conversation_id));

CREATE POLICY "Participants can send messages"
ON public.messages FOR INSERT TO authenticated
WITH CHECK (
  sender_id = (SELECT auth.uid())
  AND public.can_send_in_conversation(conversation_id)
);

CREATE POLICY "Senders can edit own messages"
ON public.messages FOR UPDATE TO authenticated
USING (
  sender_id = (SELECT auth.uid())
  AND public.can_send_in_conversation(conversation_id)
)
WITH CHECK (
  sender_id = (SELECT auth.uid())
  AND public.can_send_in_conversation(conversation_id)
);

CREATE POLICY "Senders can delete own messages"
ON public.messages FOR DELETE TO authenticated
USING (
  public.is_active_user()
  AND sender_id = (SELECT auth.uid())
  AND public.is_conversation_participant(conversation_id)
);

-- public.attachments
DROP POLICY IF EXISTS "Conversation participants can view attachments" ON public.attachments;
DROP POLICY IF EXISTS "Users can insert attachments for their messages" ON public.attachments;
DROP POLICY IF EXISTS "Uploaders can delete their attachments" ON public.attachments;

CREATE POLICY "Conversation participants can view attachments"
ON public.attachments FOR SELECT TO authenticated
USING (
  public.is_active_user()
  AND EXISTS (
    SELECT 1
    FROM public.messages m
    WHERE m.id = attachments.message_id
      AND public.is_conversation_participant(m.conversation_id)
      AND NOT public.is_direct_conversation_blocked(m.conversation_id)
  )
);

CREATE POLICY "Users can insert attachments for their messages"
ON public.attachments FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND uploaded_by = (SELECT auth.uid())
  AND (storage.foldername(file_path))[1] = (SELECT auth.uid())::text
  AND array_length(storage.foldername(file_path), 1) = 1
  AND EXISTS (
    SELECT 1
    FROM public.messages m
    WHERE m.id = attachments.message_id
      AND m.sender_id = (SELECT auth.uid())
      AND public.can_send_in_conversation(m.conversation_id)
  )
);

CREATE POLICY "Uploaders can delete their attachments"
ON public.attachments FOR DELETE TO authenticated
USING (
  public.is_active_user()
  AND uploaded_by = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1
    FROM public.messages m
    WHERE m.id = attachments.message_id
      AND public.is_conversation_participant(m.conversation_id)
  )
);

-- public.message_reactions (resolves FOR ALL bypass)
DROP POLICY IF EXISTS "Participants can view reactions" ON public.message_reactions;
DROP POLICY IF EXISTS "Users can manage own reactions" ON public.message_reactions;
DROP POLICY IF EXISTS "Participants can add own reactions" ON public.message_reactions;
DROP POLICY IF EXISTS "Participants can remove own reactions" ON public.message_reactions;

CREATE POLICY "Participants can view reactions"
ON public.message_reactions FOR SELECT TO authenticated
USING (
  public.is_active_user()
  AND EXISTS (
    SELECT 1
    FROM public.messages m
    WHERE m.id = message_reactions.message_id
      AND public.is_conversation_participant(m.conversation_id)
  )
);

CREATE POLICY "Participants can add own reactions"
ON public.message_reactions FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND user_id = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1
    FROM public.messages m
    WHERE m.id = message_reactions.message_id
      AND public.can_send_in_conversation(m.conversation_id)
  )
);

CREATE POLICY "Participants can remove own reactions"
ON public.message_reactions FOR DELETE TO authenticated
USING (
  public.is_active_user()
  AND user_id = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1
    FROM public.messages m
    WHERE m.id = message_reactions.message_id
      AND public.is_conversation_participant(m.conversation_id)
  )
);

-- public.trusted_contacts: hide outgoing pending/rejected rows from requester
-- so email/UUID probing cannot disclose recipient identity before acceptance.
DROP POLICY IF EXISTS "Active users can send pending trusted contact requests" ON public.trusted_contacts;
DROP POLICY IF EXISTS "Participants can view their trusted contact requests" ON public.trusted_contacts;
DROP POLICY IF EXISTS "Participants can remove trusted contact requests" ON public.trusted_contacts;
DROP POLICY IF EXISTS "Participants can view accepted or incoming trusted contacts" ON public.trusted_contacts;
DROP POLICY IF EXISTS "Participants can remove accepted or incoming trusted contacts" ON public.trusted_contacts;

CREATE POLICY "Participants can view accepted or incoming trusted contacts"
ON public.trusted_contacts FOR SELECT TO authenticated
USING (
  public.is_active_user()
  AND NOT public.is_blocked_either_way(requester_id, recipient_id)
  AND (
    (status = 'accepted' AND (requester_id = (SELECT auth.uid()) OR recipient_id = (SELECT auth.uid())))
    OR (status = 'pending' AND recipient_id = (SELECT auth.uid()))
  )
);

CREATE POLICY "Participants can remove accepted or incoming trusted contacts"
ON public.trusted_contacts FOR DELETE TO authenticated
USING (
  public.is_active_user()
  AND (
    (status = 'accepted' AND (requester_id = (SELECT auth.uid()) OR recipient_id = (SELECT auth.uid())))
    OR (status = 'pending' AND recipient_id = (SELECT auth.uid()))
  )
);

-- public.memories: scope `group` visibility strictly to members of `shared_conversation_id`
-- (unrelated trusted contacts NOT in that group can NEVER view it).
DROP POLICY IF EXISTS "Active users can view authorized memories" ON public.memories;
DROP POLICY IF EXISTS "Users can create own memories" ON public.memories;
DROP POLICY IF EXISTS "Uploaders can update own memories" ON public.memories;

CREATE POLICY "Active users can view authorized memories"
ON public.memories FOR SELECT TO authenticated
USING (
  public.is_active_user()
  AND (
    uploaded_by = (SELECT auth.uid())
    OR (visibility = 'partner' AND public.is_couple_partner(uploaded_by))
    OR (visibility = 'circle' AND public.is_connected_peer(uploaded_by))
    OR (
      visibility = 'group'
      AND shared_conversation_id IS NOT NULL
      AND public.is_conversation_participant(shared_conversation_id)
      AND EXISTS (
        SELECT 1
        FROM public.conversation_participants owner_cp
        WHERE owner_cp.conversation_id = memories.shared_conversation_id
          AND owner_cp.user_id = memories.uploaded_by
      )
      AND NOT public.is_blocked_either_way((SELECT auth.uid()), uploaded_by)
    )
  )
);

CREATE POLICY "Users can create own memories"
ON public.memories FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND uploaded_by = (SELECT auth.uid())
  AND (
    (visibility IN ('private', 'partner', 'circle') AND shared_conversation_id IS NULL)
    OR (
      visibility = 'group'
      AND shared_conversation_id IS NOT NULL
      AND public.is_conversation_participant(shared_conversation_id)
      AND EXISTS (
        SELECT 1
        FROM public.conversations c
        WHERE c.id = shared_conversation_id
          AND c.type = 'group'
      )
    )
  )
);

CREATE POLICY "Uploaders can update own memories"
ON public.memories FOR UPDATE TO authenticated
USING (public.is_active_user() AND uploaded_by = (SELECT auth.uid()))
WITH CHECK (
  public.is_active_user()
  AND uploaded_by = (SELECT auth.uid())
  AND (
    (visibility IN ('private', 'partner', 'circle') AND shared_conversation_id IS NULL)
    OR (
      visibility = 'group'
      AND shared_conversation_id IS NOT NULL
      AND public.is_conversation_participant(shared_conversation_id)
      AND EXISTS (
        SELECT 1
        FROM public.conversations c
        WHERE c.id = shared_conversation_id
          AND c.type = 'group'
      )
    )
  )
);

-- 6) Fix CRITICAL storage.objects `attachments` bucket policies (no blanket SELECT, no admin bypass)
DROP POLICY IF EXISTS "Authenticated users can view attachments" ON storage.objects;
DROP POLICY IF EXISTS "Authorized users can view attachments" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can upload attachments to their own folder" ON storage.objects;
DROP POLICY IF EXISTS "Active users can upload attachments to their own folder" ON storage.objects;
DROP POLICY IF EXISTS "Users can delete their own attachments" ON storage.objects;
DROP POLICY IF EXISTS "Active users can delete their own attachments" ON storage.objects;

CREATE POLICY "Authorized users can view attachments"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'attachments'
  AND public.is_active_user()
  AND (
    -- Uploader/owner (also enables createSignedUrl right after upload)
    (storage.foldername(name))[1] = (SELECT auth.uid())::text
    -- Authorized, unblocked conversation participant for a linked chat attachment
    OR EXISTS (
      SELECT 1
      FROM public.attachments a
      JOIN public.messages m ON m.id = a.message_id
      WHERE a.file_path = storage.objects.name
        AND public.is_conversation_participant(m.conversation_id)
        AND NOT public.is_direct_conversation_blocked(m.conversation_id)
    )
    -- Authorized viewer of a memory referencing this exact storage object path
    OR EXISTS (
      SELECT 1
      FROM public.memories mem
      WHERE mem.url = storage.objects.name
        AND (
          mem.uploaded_by = (SELECT auth.uid())
          OR (mem.visibility = 'partner' AND public.is_couple_partner(mem.uploaded_by))
          OR (mem.visibility = 'circle' AND public.is_connected_peer(mem.uploaded_by))
          OR (
            mem.visibility = 'group'
            AND mem.shared_conversation_id IS NOT NULL
            AND public.is_conversation_participant(mem.shared_conversation_id)
            AND EXISTS (
              SELECT 1
              FROM public.conversation_participants owner_cp
              WHERE owner_cp.conversation_id = mem.shared_conversation_id
                AND owner_cp.user_id = mem.uploaded_by
            )
            AND NOT public.is_blocked_either_way((SELECT auth.uid()), mem.uploaded_by)
          )
        )
    )
  )
);

CREATE POLICY "Active users can upload attachments to their own folder"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'attachments'
  AND public.is_active_user()
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  AND array_length(storage.foldername(name), 1) = 1
);

CREATE POLICY "Active users can delete their own attachments"
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'attachments'
  AND public.is_active_user()
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  AND (owner IS NULL OR owner = (SELECT auth.uid()) OR owner_id = (SELECT auth.uid())::text)
);

-- 6b) Server-side storage object ownership verification triggers for messages & memories
--     Prevents linking another user's storage object path (or bypassing RLS via object URLs).
CREATE OR REPLACE FUNCTION private.verify_attachment_object_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW.file_path IS DISTINCT FROM OLD.file_path
    OR NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by
    OR NEW.message_id IS DISTINCT FROM OLD.message_id
  ) THEN
    RAISE EXCEPTION 'Attachment ownership and object path cannot be changed' USING ERRCODE = '42501';
  END IF;

  IF NEW.file_path IS NULL
     OR btrim(NEW.file_path) = ''
     OR NEW.file_path ~* '^(https?|data|blob):'
     OR (storage.foldername(NEW.file_path))[1] IS DISTINCT FROM NEW.uploaded_by::text
     OR array_length(storage.foldername(NEW.file_path), 1) IS DISTINCT FROM 1
     OR NOT EXISTS (
       SELECT 1
       FROM storage.objects o
       WHERE o.bucket_id = 'attachments'
         AND o.name = NEW.file_path
         AND (o.owner = NEW.uploaded_by OR o.owner_id = NEW.uploaded_by::text)
     ) THEN
    RAISE EXCEPTION 'Attachment must reference a storage file owned by the uploader'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.verify_attachment_object_ownership() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_attachments_verify_object_ownership ON public.attachments;
CREATE TRIGGER trg_attachments_verify_object_ownership
  BEFORE INSERT OR UPDATE ON public.attachments
  FOR EACH ROW
  EXECUTE FUNCTION private.verify_attachment_object_ownership();

CREATE OR REPLACE FUNCTION private.verify_memory_object_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.uploaded_by IS DISTINCT FROM OLD.uploaded_by THEN
    RAISE EXCEPTION 'Memory owner cannot be changed' USING ERRCODE = '42501';
  END IF;

  IF NEW.url IS NULL OR btrim(NEW.url) = '' THEN
    RAISE EXCEPTION 'Memory media reference is required';
  END IF;

  -- Block referencing Supabase Storage object endpoints via raw URLs
  IF lower(NEW.url) LIKE '%/storage/v1/object/%' THEN
    RAISE EXCEPTION 'Use storage object paths owned by the uploader, not raw storage URLs'
      USING ERRCODE = '42501';
  END IF;

  -- Storage path references (non-https external URLs) must exist in `attachments` and belong to uploaded_by
  IF NEW.url !~* '^https://' THEN
    IF NEW.url ~* '^(http|data|blob):'
       OR (storage.foldername(NEW.url))[1] IS DISTINCT FROM NEW.uploaded_by::text
       OR array_length(storage.foldername(NEW.url), 1) IS DISTINCT FROM 1
       OR NOT EXISTS (
         SELECT 1
         FROM storage.objects o
         WHERE o.bucket_id = 'attachments'
           AND o.name = NEW.url
           AND (o.owner = NEW.uploaded_by OR o.owner_id = NEW.uploaded_by::text)
       ) THEN
      RAISE EXCEPTION 'Memory must reference a storage file owned by the uploader'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.verify_memory_object_ownership() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_memories_verify_object_ownership ON public.memories;
CREATE TRIGGER trg_memories_verify_object_ownership
  BEFORE INSERT OR UPDATE ON public.memories
  FOR EACH ROW
  EXECUTE FUNCTION private.verify_memory_object_ownership();

-- 7) Defense-in-depth trigger: forbid modifying protected message metadata columns
CREATE OR REPLACE FUNCTION private.guard_message_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.conversation_id IS DISTINCT FROM OLD.conversation_id
     OR NEW.sender_id IS DISTINCT FROM OLD.sender_id
     OR NEW.reply_to_id IS DISTINCT FROM OLD.reply_to_id
     OR NEW.reply_to_preview IS DISTINCT FROM OLD.reply_to_preview
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected message metadata cannot be modified' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_message_update() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_messages_guard_immutable_fields ON public.messages;
CREATE TRIGGER trg_messages_guard_immutable_fields
  BEFORE UPDATE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION private.guard_message_update();

-- 8) Recompute conversation previews accurately on INSERT, UPDATE, and DELETE
CREATE OR REPLACE FUNCTION private.sync_conversation_last_message(p_conversation_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_msg_id uuid;
  v_msg_text text;
  v_msg_created_at timestamptz;
  v_att_type text;
  v_preview text;
BEGIN
  IF p_conversation_id IS NULL THEN
    RETURN;
  END IF;

  SELECT m.id, m.text, m.created_at
    INTO v_msg_id, v_msg_text, v_msg_created_at
  FROM public.messages m
  WHERE m.conversation_id = p_conversation_id
  ORDER BY m.created_at DESC, m.id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    UPDATE public.conversations c
       SET last_message = '',
           last_message_timestamp = c.created_at,
           updated_at = now()
     WHERE c.id = p_conversation_id;
    RETURN;
  END IF;

  v_preview := nullif(btrim(coalesce(v_msg_text, '')), '');
  IF v_preview IS NULL THEN
    SELECT a.file_type INTO v_att_type
    FROM public.attachments a
    WHERE a.message_id = v_msg_id
    ORDER BY a.id ASC
    LIMIT 1;

    IF v_att_type IS NOT NULL THEN
      v_preview := '[Attached ' || v_att_type || ']';
    ELSE
      v_preview := 'New message';
    END IF;
  END IF;

  UPDATE public.conversations c
     SET last_message = left(v_preview, 200),
         last_message_timestamp = v_msg_created_at,
         updated_at = now()
   WHERE c.id = p_conversation_id;
END;
$$;
REVOKE ALL ON FUNCTION private.sync_conversation_last_message(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.trg_messages_sync_preview()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.sync_conversation_last_message(COALESCE(NEW.conversation_id, OLD.conversation_id));
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION private.trg_messages_sync_preview() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.trg_attachments_sync_preview()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conv_id uuid;
BEGIN
  SELECT m.conversation_id INTO v_conv_id
  FROM public.messages m
  WHERE m.id = COALESCE(NEW.message_id, OLD.message_id);

  IF v_conv_id IS NOT NULL THEN
    PERFORM private.sync_conversation_last_message(v_conv_id);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION private.trg_attachments_sync_preview() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_messages_update_conversation_preview ON public.messages;
DROP TRIGGER IF EXISTS trg_messages_sync_conversation_preview ON public.messages;
CREATE TRIGGER trg_messages_sync_conversation_preview
  AFTER INSERT OR UPDATE OR DELETE ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_messages_sync_preview();

DROP TRIGGER IF EXISTS trg_attachments_sync_conversation_preview ON public.attachments;
CREATE TRIGGER trg_attachments_sync_conversation_preview
  AFTER INSERT OR DELETE ON public.attachments
  FOR EACH ROW
  EXECUTE FUNCTION private.trg_attachments_sync_preview();

-- Clean up superseded public trigger function if a previous draft ever created one
DROP FUNCTION IF EXISTS public.update_conversation_last_message();
DROP FUNCTION IF EXISTS private.update_conversation_last_message();

-- 9) Internal atomic helper in private schema (NOT callable by anon, authenticated, or service_role)
CREATE OR REPLACE FUNCTION private.create_or_get_direct_conversation(
  p_actor_id uuid,
  p_target_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pair_key text;
  v_conv_id uuid;
BEGIN
  IF p_actor_id IS NULL OR p_target_id IS NULL THEN
    RAISE EXCEPTION 'Both participants are required';
  END IF;

  IF p_actor_id = p_target_id THEN
    RAISE EXCEPTION 'Cannot start a direct conversation with yourself';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_actor_id AND p.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active account required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_target_id AND p.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Recipient account is not available';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks b
    WHERE (b.blocker_id = p_actor_id AND b.blocked_id = p_target_id)
       OR (b.blocker_id = p_target_id AND b.blocked_id = p_actor_id)
  ) THEN
    RAISE EXCEPTION 'Cannot start a conversation with a blocked user' USING ERRCODE = '42501';
  END IF;

  v_pair_key := least(p_actor_id::text, p_target_id::text)
                  || ':' ||
                greatest(p_actor_id::text, p_target_id::text);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('privatecircle:dm:' || v_pair_key, 0)
  );

  SELECT c.id INTO v_conv_id
  FROM public.conversations c
  WHERE c.type = 'direct'
    AND c.direct_pair_key = v_pair_key
  LIMIT 1;

  IF v_conv_id IS NOT NULL THEN
    RETURN v_conv_id;
  END IF;

  -- Fallback for any legacy direct chat without direct_pair_key populated yet
  SELECT c.id INTO v_conv_id
  FROM public.conversations c
  WHERE c.type = 'direct'
    AND (SELECT count(*) FROM public.conversation_participants cp WHERE cp.conversation_id = c.id) = 2
    AND EXISTS (
      SELECT 1 FROM public.conversation_participants cp
      WHERE cp.conversation_id = c.id AND cp.user_id = p_actor_id
    )
    AND EXISTS (
      SELECT 1 FROM public.conversation_participants cp
      WHERE cp.conversation_id = c.id AND cp.user_id = p_target_id
    )
  ORDER BY c.created_at ASC
  LIMIT 1;

  IF v_conv_id IS NOT NULL THEN
    UPDATE public.conversations
       SET direct_pair_key = v_pair_key
     WHERE id = v_conv_id AND direct_pair_key IS NULL;
    RETURN v_conv_id;
  END IF;

  INSERT INTO public.conversations (
    type,
    is_circle,
    direct_pair_key,
    name,
    description,
    created_by,
    last_message,
    last_message_timestamp
  )
  VALUES (
    'direct',
    false,
    v_pair_key,
    'Direct Chat',
    'Private direct conversation',
    p_actor_id,
    '',
    now()
  )
  RETURNING id INTO v_conv_id;

  INSERT INTO public.conversation_participants (conversation_id, user_id, role)
  VALUES
    (v_conv_id, p_actor_id, 'member'),
    (v_conv_id, p_target_id, 'member')
  ON CONFLICT (conversation_id, user_id) DO NOTHING;

  RETURN v_conv_id;
END;
$$;
REVOKE ALL ON FUNCTION private.create_or_get_direct_conversation(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 10) Direct messaging RPCs (authenticated only; revoked from PUBLIC, anon, service_role)

CREATE OR REPLACE FUNCTION public.start_direct_conversation(p_target_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
  v_target_is_admin boolean;
BEGIN
  IF v_caller IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Recipient is required';
  END IF;

  IF p_target_user_id = v_caller THEN
    RAISE EXCEPTION 'Cannot start a direct conversation with yourself';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = p_target_user_id
      AND p.role = 'admin'
      AND p.status = 'active'
  ) INTO v_target_is_admin;

  IF NOT (
    public.is_connected_peer(p_target_user_id)
    OR public.is_admin()
    OR v_target_is_admin
  ) THEN
    RAISE EXCEPTION 'You can only start a conversation with an approved trusted contact or administrator'
      USING ERRCODE = '42501';
  END IF;

  RETURN private.create_or_get_direct_conversation(v_caller, p_target_user_id);
END;
$$;
REVOKE ALL ON FUNCTION public.start_direct_conversation(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.start_direct_conversation(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.start_admin_conversation()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
  v_admin_id uuid;
BEGIN
  IF v_caller IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  SELECT p.id INTO v_admin_id
  FROM public.profiles p
  WHERE p.role = 'admin'
    AND p.status = 'active'
    AND p.id <> v_caller
  ORDER BY p.created_at ASC
  LIMIT 1;

  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'No administrator is currently available to message';
  END IF;

  RETURN private.create_or_get_direct_conversation(v_caller, v_admin_id);
END;
$$;
REVOKE ALL ON FUNCTION public.start_admin_conversation() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.start_admin_conversation() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_create_direct_conversation(p_target_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
BEGIN
  IF v_caller IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Only an active administrator can start member conversations'
      USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Member ID is required';
  END IF;

  RETURN private.create_or_get_direct_conversation(v_caller, p_target_user_id);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_create_direct_conversation(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_direct_conversation(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.list_my_conversation_peers()
RETURNS TABLE (
  conversation_id uuid,
  user_id uuid,
  name text,
  avatar_bg text,
  avatar_url text,
  role text,
  status text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
BEGIN
  IF v_caller IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    other.conversation_id,
    p.id AS user_id,
    p.name,
    p.avatar_bg,
    p.avatar_url,
    p.role,
    p.status
  FROM public.conversation_participants me
  JOIN public.conversation_participants other
    ON other.conversation_id = me.conversation_id
   AND other.user_id <> v_caller
  JOIN public.profiles p
    ON p.id = other.user_id
  WHERE me.user_id = v_caller;
END;
$$;
REVOKE ALL ON FUNCTION public.list_my_conversation_peers() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.list_my_conversation_peers() TO authenticated;

-- 11) Privacy-preserving trusted-contact request, listing & block listing RPCs
--     (No full directory exposure; no email enumeration.)

CREATE OR REPLACE FUNCTION public.request_trusted_contact_by_email(p_email text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
  v_clean_email text := lower(btrim(coalesce(p_email, '')));
  v_target_id uuid;
  v_existing_id uuid;
  v_existing_status text;
  v_generic_msg text := 'If that email belongs to an active PrivateCircle member, a trusted-contact request is now pending.';
BEGIN
  IF v_caller IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  IF v_clean_email = '' OR length(v_clean_email) > 320
     OR v_clean_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' THEN
    RAISE EXCEPTION 'Please enter a valid email address';
  END IF;

  SELECT p.id INTO v_target_id
  FROM public.profiles p
  WHERE lower(p.email) = v_clean_email
    AND p.status = 'active'
    AND p.id <> v_caller
  LIMIT 1;

  -- Return identical generic response when not found or blocked to prevent email enumeration
  IF v_target_id IS NULL THEN
    RETURN v_generic_msg;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks b
    WHERE (b.blocker_id = v_caller AND b.blocked_id = v_target_id)
       OR (b.blocker_id = v_target_id AND b.blocked_id = v_caller)
  ) THEN
    RETURN v_generic_msg;
  END IF;

  SELECT tc.id, tc.status INTO v_existing_id, v_existing_status
  FROM public.trusted_contacts tc
  WHERE (tc.requester_id = v_caller AND tc.recipient_id = v_target_id)
     OR (tc.requester_id = v_target_id AND tc.recipient_id = v_caller)
  LIMIT 1;

  IF v_existing_id IS NULL THEN
    INSERT INTO public.trusted_contacts (requester_id, recipient_id, status, accepted_at)
    VALUES (v_caller, v_target_id, 'pending', NULL)
    ON CONFLICT DO NOTHING;
  ELSIF v_existing_status = 'rejected' THEN
    -- Allow a fresh request only after previous rejection (never auto-accepts)
    UPDATE public.trusted_contacts
       SET requester_id = v_caller,
           recipient_id = v_target_id,
           status = 'pending',
           accepted_at = NULL,
           updated_at = now()
     WHERE id = v_existing_id
       AND status = 'rejected';
  END IF;

  RETURN v_generic_msg;
END;
$$;
REVOKE ALL ON FUNCTION public.request_trusted_contact_by_email(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.request_trusted_contact_by_email(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.list_my_trusted_contacts()
RETURNS TABLE (
  id uuid,
  peer_id uuid,
  peer_name text,
  peer_avatar_bg text,
  peer_avatar_url text,
  status text,
  direction text,
  created_at timestamptz,
  accepted_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
BEGIN
  IF v_caller IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    tc.id,
    p.id AS peer_id,
    p.name AS peer_name,
    p.avatar_bg AS peer_avatar_bg,
    p.avatar_url AS peer_avatar_url,
    tc.status,
    CASE WHEN tc.requester_id = v_caller THEN 'outgoing'::text ELSE 'incoming'::text END AS direction,
    tc.created_at,
    tc.accepted_at
  FROM public.trusted_contacts tc
  JOIN public.profiles p
    ON p.id = CASE WHEN tc.requester_id = v_caller THEN tc.recipient_id ELSE tc.requester_id END
  WHERE (
    (tc.status = 'accepted' AND (tc.requester_id = v_caller OR tc.recipient_id = v_caller))
    OR (tc.status = 'pending' AND tc.recipient_id = v_caller)
  )
    AND p.status = 'active'
    AND NOT EXISTS (
      SELECT 1 FROM public.user_blocks b
      WHERE (b.blocker_id = v_caller AND b.blocked_id = p.id)
         OR (b.blocker_id = p.id AND b.blocked_id = v_caller)
    )
  ORDER BY tc.updated_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.list_my_trusted_contacts() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.list_my_trusted_contacts() TO authenticated;

-- 12) Enable Realtime delivery for new conversations and newly attached media
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'conversation_participants'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_participants;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'attachments'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.attachments;
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.list_my_blocked_users()
RETURNS TABLE (
  blocked_id uuid,
  name text,
  avatar_bg text,
  avatar_url text,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
BEGIN
  IF v_caller IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    b.blocked_id,
    p.name,
    p.avatar_bg,
    p.avatar_url,
    b.created_at
  FROM public.user_blocks b
  JOIN public.profiles p ON p.id = b.blocked_id
  WHERE b.blocker_id = v_caller
  ORDER BY b.created_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.list_my_blocked_users() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.list_my_blocked_users() TO authenticated;
