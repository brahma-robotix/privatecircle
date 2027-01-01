-- ==============================================================================
-- PrivateCircle Step 1 (Hardened): Direct Messaging, Storage, Contacts & Privacy
-- ==============================================================================
-- STATUS: PROPOSAL FOR REVIEW ONLY — DO NOT APPLY AUTOMATICALLY TO PRODUCTION.
--
-- Fixes all independent audit blockers in order:
--   1. Removes unconditional admin override from conversation participant
--      management (`can_manage_conversation_participants` is group-creator only).
--   2. Fixes CRITICAL `storage.objects` (`attachments` bucket) SELECT policy
--      (previously `bucket_id = 'attachments'` for ANY authenticated user!).
--      Restricts SELECT to active owner, authorized unblocked conversation
--      participants, or authorized memory viewers — zero admin bypass.
--      Adds `is_active_user()` to attachments INSERT/DELETE and single-folder
--      check on INSERT.
--   3. Enforces `is_active_user()` and bidirectional block restrictions across
--      messages (INSERT/UPDATE), attachments (INSERT), message_reactions
--      (INSERT), storage attachment reads, and direct conversation creation.
--   4. Restricts `public.messages` UPDATE to `(text, is_edited, updated_at)`
--      via BOTH column-level GRANT AND a `BEFORE UPDATE` immutability trigger
--      guarding `id`, `conversation_id`, `sender_id`, `reply_to_id`,
--      `reply_to_preview`, and `created_at`.
--   5. Adds privacy-safe trusted-contact & block RPCs (no directory enumeration):
--      `request_trusted_contact_by_email(text)`, `list_my_trusted_contacts()`,
--      `list_my_blocked_users()` (reuses live `accept_trusted_contact_request`,
--      `reject_trusted_contact_request`, `trusted_contacts`, `user_blocks`, and
--      `private.revoke_relationships_on_user_block()`).
--   6. Fixes conversation previews on message INSERT, UPDATE, and DELETE (plus
--      attachment INSERT/DELETE) via `private.sync_conversation_last_message()`.
--   7. Keeps `admin_directory`, `circle_directory`, and `shared_locations`
--      locked to `authenticated` (no PUBLIC/anon access) and explicitly revokes
--      `PUBLIC, anon, service_role` on user-scoped `public` RPCs and
--      `PUBLIC, anon, authenticated, service_role` on all `private.*` helpers.
--   8. Preserves existing conversations, messages, profiles, invitations,
--      couple_connections, trusted_contacts, and user_blocks.
-- ==============================================================================

-- 1) Ensure RLS is enabled on all affected tables
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trusted_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;

-- 2) Additive schema updates on public.conversations
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS is_circle boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS direct_pair_key text;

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
REVOKE ALL ON TABLE public.shared_locations FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.shared_locations TO authenticated;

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
  public.is_active_user()
  AND sender_id = (SELECT auth.uid())
  AND public.is_conversation_participant(conversation_id)
  AND NOT public.is_direct_conversation_blocked(conversation_id)
);

CREATE POLICY "Senders can edit own messages"
ON public.messages FOR UPDATE TO authenticated
USING (
  public.is_active_user()
  AND sender_id = (SELECT auth.uid())
  AND public.is_conversation_participant(conversation_id)
  AND NOT public.is_direct_conversation_blocked(conversation_id)
)
WITH CHECK (
  public.is_active_user()
  AND sender_id = (SELECT auth.uid())
  AND public.is_conversation_participant(conversation_id)
  AND NOT public.is_direct_conversation_blocked(conversation_id)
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
  AND EXISTS (
    SELECT 1
    FROM public.messages m
    WHERE m.id = attachments.message_id
      AND m.sender_id = (SELECT auth.uid())
      AND public.is_conversation_participant(m.conversation_id)
      AND NOT public.is_direct_conversation_blocked(m.conversation_id)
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
      AND public.is_conversation_participant(m.conversation_id)
      AND NOT public.is_direct_conversation_blocked(m.conversation_id)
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
          OR (mem.visibility IN ('circle', 'group') AND public.is_connected_peer(mem.uploaded_by))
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
);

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
  WHERE (tc.requester_id = v_caller OR tc.recipient_id = v_caller)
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
