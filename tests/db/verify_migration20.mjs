import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const MIGRATION_PATH = resolve(
  __dirname,
  '../../supabase/chunks/20-chat-direct-messaging-and-privacy.sql'
);
const migrationSql = readFileSync(MIGRATION_PATH, 'utf8');

const IDS = {
  admin: '00000000-0000-4000-8000-000000000001',
  memberA: '00000000-0000-4000-8000-000000000002',
  memberB: '00000000-0000-4000-8000-000000000003',
  memberC: '00000000-0000-4000-8000-000000000004',
  memberD: '00000000-0000-4000-8000-000000000006',
  suspended: '00000000-0000-4000-8000-000000000005',
};

const results = [];
function assertTest(name, cond, detail = '') {
  results.push({ name, passed: Boolean(cond), detail });
  if (!cond) console.error(`FAIL: ${name} — ${detail}`);
}

async function expectError(fn, expectedCode = '42501') {
  try {
    await fn();
    return {
      ok: false,
      code: null,
      error: null,
      detail: `expected SQLSTATE ${expectedCode}, but query succeeded`,
    };
  } catch (err) {
    const actualCode = err?.code || null;
    const ok = actualCode === expectedCode;
    return {
      ok,
      code: actualCode,
      error: err,
      detail: ok
        ? `SQLSTATE ${actualCode}`
        : `expected SQLSTATE ${expectedCode}, got ${actualCode || 'none'} (${err?.message || err})`,
    };
  }
}

async function run() {
  const db = new PGlite();

  async function execAs(role, userId, fn) {
    await db.exec('BEGIN');
    try {
      await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify(userId ? { sub: userId, role } : {}),
      ]);
      await db.exec(`SET LOCAL ROLE ${role}`);
      const res = await fn();
      await db.exec('COMMIT');
      return res;
    } catch (e) {
      await db.exec('ROLLBACK');
      throw e;
    }
  }

  // Bootstrap minimal Supabase-equivalent schemas, roles, tables, views & live baseline policies.
  // Contains zero production secrets, credentials, or external network connections.
  await db.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN;

    CREATE SCHEMA auth;
    CREATE SCHEMA private;
    CREATE SCHEMA storage;

    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
    REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;

    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub', '')::uuid;
    $$;

    CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
      SELECT CASE
        WHEN position('/' IN name) = 0 THEN ARRAY[]::text[]
        ELSE (string_to_array(name, '/'))[1 : array_length(string_to_array(name, '/'), 1) - 1]
      END;
    $$;

    CREATE PUBLICATION supabase_realtime;

    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text NOT NULL);

    CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean DEFAULT false);
    INSERT INTO storage.buckets VALUES ('attachments','attachments',false), ('avatars','avatars',false);

    CREATE TABLE storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id text NOT NULL REFERENCES storage.buckets(id),
      name text NOT NULL,
      owner uuid,
      owner_id text,
      UNIQUE (bucket_id, name)
    );
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO authenticated, anon;

    CREATE TABLE public.profiles (
      id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
      email text NOT NULL,
      name text NOT NULL,
      role text NOT NULL CHECK (role IN ('admin','member')),
      status text NOT NULL CHECK (status IN ('active','suspended')),
      avatar_bg text NOT NULL DEFAULT '#6366f1',
      avatar_url text,
      bio text DEFAULT '',
      partner_id uuid,
      location_settings jsonb NOT NULL DEFAULT '{"enabled":false,"audience":"off","duration":"always"}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, UPDATE ON public.profiles TO authenticated;
    CREATE POLICY "Users can view own profile" ON public.profiles FOR SELECT TO authenticated USING (id = (SELECT auth.uid()));

    CREATE TABLE public.couple_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user1_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      user2_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      invite_code text UNIQUE NOT NULL,
      status text NOT NULL CHECK (status IN ('pending','connected','rejected','revoked')),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.couple_connections ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.couple_connections TO authenticated;

    CREATE TABLE public.trusted_contacts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      requester_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      status text NOT NULL CHECK (status IN ('pending','accepted','rejected')),
      accepted_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (requester_id <> recipient_id)
    );
    CREATE UNIQUE INDEX idx_trusted_contacts_unique_pair ON public.trusted_contacts (LEAST(requester_id, recipient_id), GREATEST(requester_id, recipient_id));
    ALTER TABLE public.trusted_contacts ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, DELETE ON public.trusted_contacts TO authenticated;

    CREATE TABLE public.user_blocks (
      blocker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      blocked_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (blocker_id, blocked_id),
      CHECK (blocker_id <> blocked_id)
    );
    ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, DELETE ON public.user_blocks TO authenticated;

    CREATE TABLE public.conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      type text NOT NULL CHECK (type IN ('direct','group')),
      name text NOT NULL,
      description text DEFAULT '',
      created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
      last_message text DEFAULT '',
      last_message_timestamp timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversations TO authenticated, anon;

    CREATE TABLE public.conversation_participants (
      conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin','member')),
      joined_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (conversation_id, user_id)
    );
    ALTER TABLE public.conversation_participants ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversation_participants TO authenticated;

    CREATE TABLE public.messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
      sender_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      text text NOT NULL DEFAULT '',
      reply_to_id uuid,
      reply_to_preview jsonb,
      is_edited boolean NOT NULL DEFAULT false,
      translated_text text,
      original_text text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.messages TO authenticated, anon;

    CREATE TABLE public.attachments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
      uploaded_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      file_path text NOT NULL,
      file_type text NOT NULL CHECK (file_type IN ('image','video','audio')),
      file_size_bytes bigint DEFAULT 0,
      duration_seconds numeric,
      original_filename text,
      waveform jsonb
    );
    ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.attachments TO authenticated, anon;

    CREATE TABLE public.message_reactions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      emoji text NOT NULL,
      UNIQUE (message_id, user_id, emoji)
    );
    ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.message_reactions TO authenticated, anon;

    CREATE TABLE public.memories (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      uploaded_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      type text NOT NULL CHECK (type IN ('image','video')),
      url text NOT NULL,
      visibility text NOT NULL DEFAULT 'partner' CHECK (visibility IN ('private','partner','circle','group')),
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.memories ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.memories TO authenticated;

    CREATE TABLE public.calendar_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
      title text NOT NULL,
      visibility text NOT NULL DEFAULT 'private',
      created_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE public.calendar_events ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.calendar_events TO authenticated;

    ALTER PUBLICATION supabase_realtime ADD TABLE public.conversations, public.messages, public.message_reactions;

    -- Live baseline helper functions
    CREATE FUNCTION public.is_active_user() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = (SELECT auth.uid()) AND p.status = 'active');
    $$;
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin' AND status = 'active');
    $$;
    CREATE FUNCTION public.is_blocked_either_way(p_user_a uuid, p_user_b uuid) RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
      IF (SELECT auth.uid()) IS NULL OR ((SELECT auth.uid()) <> p_user_a AND (SELECT auth.uid()) <> p_user_b) THEN
        RAISE EXCEPTION 'Not authorized to inspect this block relationship';
      END IF;
      RETURN EXISTS (
        SELECT 1 FROM public.user_blocks b
        WHERE (b.blocker_id = p_user_a AND b.blocked_id = p_user_b)
           OR (b.blocker_id = p_user_b AND b.blocked_id = p_user_a)
      );
    END;
    $$;
    CREATE FUNCTION public.is_connected_peer(p_other_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT p_other_user_id IS NOT NULL
        AND (SELECT auth.uid()) IS NOT NULL
        AND p_other_user_id <> (SELECT auth.uid())
        AND public.is_active_user()
        AND EXISTS (SELECT 1 FROM public.profiles tp WHERE tp.id = p_other_user_id AND tp.status = 'active')
        AND NOT public.is_blocked_either_way((SELECT auth.uid()), p_other_user_id)
        AND (
          EXISTS (SELECT 1 FROM public.couple_connections cc WHERE cc.status = 'connected' AND cc.user1_id IS NOT NULL AND cc.user2_id IS NOT NULL AND cc.user1_id <> cc.user2_id AND ((cc.user1_id = (SELECT auth.uid()) AND cc.user2_id = p_other_user_id) OR (cc.user2_id = (SELECT auth.uid()) AND cc.user1_id = p_other_user_id)))
          OR EXISTS (SELECT 1 FROM public.trusted_contacts tc WHERE tc.status = 'accepted' AND ((tc.requester_id = (SELECT auth.uid()) AND tc.recipient_id = p_other_user_id) OR (tc.recipient_id = (SELECT auth.uid()) AND tc.requester_id = p_other_user_id)))
        );
    $$;
    CREATE FUNCTION public.is_couple_partner(p_other_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT p_other_user_id IS NOT NULL
        AND (SELECT auth.uid()) IS NOT NULL
        AND p_other_user_id <> (SELECT auth.uid())
        AND public.is_active_user()
        AND EXISTS (SELECT 1 FROM public.profiles tp WHERE tp.id = p_other_user_id AND tp.status = 'active')
        AND NOT public.is_blocked_either_way((SELECT auth.uid()), p_other_user_id)
        AND EXISTS (SELECT 1 FROM public.couple_connections cc WHERE cc.status = 'connected' AND cc.user1_id IS NOT NULL AND cc.user2_id IS NOT NULL AND cc.user1_id <> cc.user2_id AND ((cc.user1_id = (SELECT auth.uid()) AND cc.user2_id = p_other_user_id) OR (cc.user2_id = (SELECT auth.uid()) AND cc.user1_id = p_other_user_id)));
    $$;
    CREATE FUNCTION public.can_manage_conversation_participants(p_conversation_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT public.is_admin() OR EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_conversation_id AND c.created_by = auth.uid());
    $$;
    CREATE FUNCTION public.is_conversation_participant(p_conversation_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (SELECT 1 FROM public.conversation_participants cp WHERE cp.conversation_id = p_conversation_id AND cp.user_id = auth.uid());
    $$;
    CREATE FUNCTION public.accept_trusted_contact_request(p_request_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    DECLARE v_req uuid; v_rec uuid; v_status text;
    BEGIN
      IF (SELECT auth.uid()) IS NULL OR NOT public.is_active_user() THEN RAISE EXCEPTION 'Active user required'; END IF;
      SELECT requester_id, recipient_id, status INTO v_req, v_rec, v_status FROM public.trusted_contacts WHERE id = p_request_id FOR UPDATE;
      IF NOT FOUND OR v_rec <> (SELECT auth.uid()) OR v_status <> 'pending' THEN RAISE EXCEPTION 'Not actionable'; END IF;
      IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_req AND status = 'active') OR public.is_blocked_either_way(v_req, v_rec) THEN RAISE EXCEPTION 'Blocked or inactive'; END IF;
      UPDATE public.trusted_contacts SET status = 'accepted', accepted_at = now(), updated_at = now() WHERE id = p_request_id;
      RETURN true;
    END;
    $$;
    CREATE FUNCTION public.reject_trusted_contact_request(p_request_id uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    DECLARE v_rec uuid; v_status text;
    BEGIN
      IF (SELECT auth.uid()) IS NULL OR NOT public.is_active_user() THEN RAISE EXCEPTION 'Active user required'; END IF;
      SELECT recipient_id, status INTO v_rec, v_status FROM public.trusted_contacts WHERE id = p_request_id FOR UPDATE;
      IF NOT FOUND OR v_rec <> (SELECT auth.uid()) OR v_status <> 'pending' THEN RAISE EXCEPTION 'Not actionable'; END IF;
      UPDATE public.trusted_contacts SET status = 'rejected', accepted_at = NULL, updated_at = now() WHERE id = p_request_id;
      RETURN true;
    END;
    $$;
    CREATE FUNCTION private.revoke_relationships_on_user_block() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
      DELETE FROM public.trusted_contacts tc WHERE (tc.requester_id = NEW.blocker_id AND tc.recipient_id = NEW.blocked_id) OR (tc.requester_id = NEW.blocked_id AND tc.recipient_id = NEW.blocker_id);
      UPDATE public.couple_connections cc SET status = 'revoked', updated_at = now() WHERE cc.status IN ('pending','connected') AND ((cc.user1_id = NEW.blocker_id AND cc.user2_id = NEW.blocked_id) OR (cc.user1_id = NEW.blocked_id AND cc.user2_id = NEW.blocker_id));
      UPDATE public.profiles p SET partner_id = NULL, updated_at = now() WHERE (p.id = NEW.blocker_id AND p.partner_id = NEW.blocked_id) OR (p.id = NEW.blocked_id AND p.partner_id = NEW.blocker_id);
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER trg_revoke_relationships_on_user_block AFTER INSERT ON public.user_blocks FOR EACH ROW EXECUTE FUNCTION private.revoke_relationships_on_user_block();

    -- Baseline views (including the pre-fix shared_locations bug allowing trusted contacts!)
    CREATE VIEW public.admin_directory AS SELECT id, email, name, role, status, avatar_bg, bio, created_at, avatar_url FROM public.profiles WHERE public.is_admin();
    CREATE VIEW public.circle_directory AS
      SELECT id, name, avatar_bg, bio, created_at, avatar_url FROM public.profiles p
      WHERE public.is_active_user() AND p.status = 'active'
        AND (p.id = (SELECT auth.uid()) OR (NOT public.is_blocked_either_way((SELECT auth.uid()), p.id) AND (
          EXISTS (SELECT 1 FROM public.couple_connections cc WHERE cc.status='connected' AND cc.user1_id IS NOT NULL AND cc.user2_id IS NOT NULL AND cc.user1_id<>cc.user2_id AND ((cc.user1_id=(SELECT auth.uid()) AND cc.user2_id=p.id) OR (cc.user2_id=(SELECT auth.uid()) AND cc.user1_id=p.id)))
          OR EXISTS (SELECT 1 FROM public.trusted_contacts tc WHERE tc.status='accepted' AND ((tc.requester_id=(SELECT auth.uid()) AND tc.recipient_id=p.id) OR (tc.recipient_id=(SELECT auth.uid()) AND tc.requester_id=p.id)))
        )));
    CREATE VIEW public.shared_locations AS
      SELECT id, name, avatar_bg, jsonb_build_object('enabled', location_settings->'enabled', 'duration', location_settings->'duration', 'audience', location_settings->'audience') AS location_settings
      FROM public.profiles p WHERE public.is_active_user() AND p.status = 'active'
        AND (p.id = (SELECT auth.uid()) OR ((p.location_settings->>'enabled')='true' AND NOT public.is_blocked_either_way((SELECT auth.uid()), p.id) AND (
          ((p.location_settings->>'audience') IN ('partner','partner_and_admin') AND (
            EXISTS (SELECT 1 FROM public.couple_connections cc WHERE cc.status='connected' AND cc.user1_id IS NOT NULL AND cc.user2_id IS NOT NULL AND cc.user1_id<>cc.user2_id AND ((cc.user1_id=(SELECT auth.uid()) AND cc.user2_id=p.id) OR (cc.user2_id=(SELECT auth.uid()) AND cc.user1_id=p.id)))
            OR EXISTS (SELECT 1 FROM public.trusted_contacts tc WHERE tc.status='accepted' AND ((tc.requester_id=(SELECT auth.uid()) AND tc.recipient_id=p.id) OR (tc.recipient_id=(SELECT auth.uid()) AND tc.requester_id=p.id)))
          ))
        )));

    -- Pre-fix baseline policies
    CREATE POLICY "Users can create conversations" ON public.conversations FOR INSERT TO authenticated WITH CHECK (created_by = auth.uid());
    CREATE POLICY "Users can view conversations they participate in" ON public.conversations FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.conversation_participants cp WHERE cp.conversation_id = conversations.id AND cp.user_id = auth.uid()));
    CREATE POLICY "Only conversation creators or admins can add participants" ON public.conversation_participants FOR INSERT TO authenticated WITH CHECK (public.can_manage_conversation_participants(conversation_id));
    CREATE POLICY "Participants can view conversation members" ON public.conversation_participants FOR SELECT TO authenticated USING (public.is_conversation_participant(conversation_id));
    CREATE POLICY "Participants can read messages" ON public.messages FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.conversation_participants cp WHERE cp.conversation_id = messages.conversation_id AND cp.user_id = auth.uid()));
    CREATE POLICY "Participants can send messages" ON public.messages FOR INSERT TO authenticated WITH CHECK (sender_id = auth.uid() AND EXISTS (SELECT 1 FROM public.conversation_participants cp WHERE cp.conversation_id = messages.conversation_id AND cp.user_id = auth.uid()));
    CREATE POLICY "Senders can edit or delete own messages" ON public.messages FOR UPDATE TO authenticated USING (sender_id = auth.uid()) WITH CHECK (sender_id = auth.uid());
    CREATE POLICY "Senders can delete own messages" ON public.messages FOR DELETE TO authenticated USING (sender_id = auth.uid());
    CREATE POLICY "Conversation participants can view attachments" ON public.attachments FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.messages m JOIN public.conversation_participants cp ON cp.conversation_id = m.conversation_id WHERE m.id = attachments.message_id AND cp.user_id = auth.uid()));
    CREATE POLICY "Users can insert attachments for their messages" ON public.attachments FOR INSERT TO authenticated WITH CHECK (uploaded_by = auth.uid());
    CREATE POLICY "Uploaders can delete their attachments" ON public.attachments FOR DELETE TO authenticated USING (uploaded_by = auth.uid());
    CREATE POLICY "Participants can view reactions" ON public.message_reactions FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.messages m JOIN public.conversation_participants cp ON cp.conversation_id = m.conversation_id WHERE m.id = message_reactions.message_id AND cp.user_id = auth.uid()));
    CREATE POLICY "Users can manage own reactions" ON public.message_reactions FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    CREATE POLICY "Authenticated users can view attachments" ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'attachments');
    CREATE POLICY "Authenticated users can upload attachments to their own folder" ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'attachments' AND (auth.uid())::text = (storage.foldername(name))[1]);
    CREATE POLICY "Users can delete their own attachments" ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'attachments' AND (auth.uid())::text = (storage.foldername(name))[1]);

    CREATE POLICY "Participants can remove trusted contact requests" ON public.trusted_contacts FOR DELETE TO authenticated USING (public.is_active_user() AND (requester_id = (SELECT auth.uid()) OR recipient_id = (SELECT auth.uid())));
    CREATE POLICY "Active users can send pending trusted contact requests" ON public.trusted_contacts FOR INSERT TO authenticated WITH CHECK (public.is_active_user() AND requester_id = (SELECT auth.uid()) AND requester_id <> recipient_id AND status = 'pending' AND accepted_at IS NULL AND NOT public.is_blocked_either_way(requester_id, recipient_id));
    CREATE POLICY "Participants can view their trusted contact requests" ON public.trusted_contacts FOR SELECT TO authenticated USING (public.is_active_user() AND (requester_id = (SELECT auth.uid()) OR recipient_id = (SELECT auth.uid())) AND NOT public.is_blocked_either_way(requester_id, recipient_id));
    CREATE POLICY "Users can unblock users they blocked" ON public.user_blocks FOR DELETE TO authenticated USING (public.is_active_user() AND blocker_id = (SELECT auth.uid()));
    CREATE POLICY "Users can block other users" ON public.user_blocks FOR INSERT TO authenticated WITH CHECK (public.is_active_user() AND blocker_id = (SELECT auth.uid()) AND blocker_id <> blocked_id);
    CREATE POLICY "Users can view own block actions" ON public.user_blocks FOR SELECT TO authenticated USING (public.is_active_user() AND blocker_id = (SELECT auth.uid()));
    CREATE POLICY "Users can create own memories" ON public.memories FOR INSERT TO authenticated WITH CHECK (public.is_active_user() AND uploaded_by = (SELECT auth.uid()));
    CREATE POLICY "Active users can view authorized memories" ON public.memories FOR SELECT TO authenticated USING (public.is_active_user() AND (uploaded_by = (SELECT auth.uid()) OR (visibility = 'partner' AND public.is_couple_partner(uploaded_by)) OR (visibility IN ('circle','group') AND public.is_connected_peer(uploaded_by))));
    CREATE POLICY "Users can create own calendar events" ON public.calendar_events FOR INSERT TO authenticated WITH CHECK (public.is_active_user() AND owner_id = (SELECT auth.uid()));
    CREATE POLICY "Active users can view authorized calendar events" ON public.calendar_events FOR SELECT TO authenticated USING (public.is_active_user() AND (owner_id = (SELECT auth.uid()) OR (visibility = 'partner' AND public.is_couple_partner(owner_id)) OR (visibility IN ('circle','group') AND public.is_connected_peer(owner_id))));

    -- Seed 1 Admin + 4 Members + 1 Suspended user
    INSERT INTO auth.users VALUES
      ('${IDS.admin}', 'admin@example.test'),
      ('${IDS.memberA}', 'a@example.test'),
      ('${IDS.memberB}', 'b@example.test'),
      ('${IDS.memberC}', 'c@example.test'),
      ('${IDS.memberD}', 'd@example.test'),
      ('${IDS.suspended}', 's@example.test');
    INSERT INTO public.profiles (id, email, name, role, status, location_settings) VALUES
      ('${IDS.admin}', 'admin@example.test', 'Admin', 'admin', 'active', '{"enabled":false,"audience":"off","duration":"always"}'::jsonb),
      ('${IDS.memberA}', 'a@example.test', 'Member A', 'member', 'active', '{"enabled":true,"audience":"partner","duration":"always","coordinates":{"lat":12.9,"lng":77.6}}'::jsonb),
      ('${IDS.memberB}', 'b@example.test', 'Member B', 'member', 'active', '{"enabled":false,"audience":"off","duration":"always"}'::jsonb),
      ('${IDS.memberC}', 'c@example.test', 'Member C', 'member', 'active', '{"enabled":false,"audience":"off","duration":"always"}'::jsonb),
      ('${IDS.memberD}', 'd@example.test', 'Member D', 'member', 'active', '{"enabled":true,"audience":"partner_and_admin","duration":"always","coordinates":{"lat":10.1,"lng":76.2}}'::jsonb),
      ('${IDS.suspended}', 's@example.test', 'Suspended S', 'member', 'suspended', '{"enabled":false,"audience":"off","duration":"always"}'::jsonb);
  `);

  // Verify baseline matches live Supabase default ('partner') BEFORE applying Migration 20
  const baselineVisDefault = (
    await db.query(
      `SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'memories' AND column_name = 'visibility'`
    )
  ).rows[0]?.column_default;
  assertTest(
    'memories_baseline_default_matches_live_partner',
    typeof baselineVisDefault === 'string' && baselineVisDefault.includes("'partner'"),
    String(baselineVisDefault)
  );

  // Apply Migration 20 VERBATIM
  await db.exec(migrationSql);
  assertTest('migration_20_applies_cleanly', true);

  // Verify Migration 20 explicitly changed public.memories.visibility default to 'private'
  const migratedVisDefault = (
    await db.query(
      `SELECT column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'memories' AND column_name = 'visibility'`
    )
  ).rows[0]?.column_default;
  assertTest(
    'memories_migration20_sets_default_private',
    typeof migratedVisDefault === 'string' &&
      migratedVisDefault.includes("'private'") &&
      !migratedVisDefault.includes("'partner'"),
    String(migratedVisDefault)
  );

  // Realtime publication includes conversation_participants & attachments
  const pubTables = (await db.query(`SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' ORDER BY tablename`)).rows.map((r) => r.tablename);
  assertTest(
    'realtime_pub_includes_participants_and_attachments',
    pubTables.includes('conversation_participants') && pubTables.includes('attachments') && pubTables.includes('conversations') && pubTables.includes('messages') && pubTables.includes('message_reactions'),
    JSON.stringify(pubTables)
  );

  // 1) Anon and private-helper lockdown (strict SQLSTATE 42501 verification)
  const rAnon = await expectError(() => execAs('anon', null, () => db.query('SELECT public.start_admin_conversation()')), '42501');
  assertTest('anon_blocked_start_admin', rAnon.ok, rAnon.detail);
  const rAnonDir = await expectError(() => execAs('anon', null, () => db.query('SELECT * FROM public.circle_directory')), '42501');
  assertTest('anon_blocked_circle_directory', rAnonDir.ok, rAnonDir.detail);
  const rPrivAuth = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`SELECT private.create_or_get_direct_conversation('${IDS.memberA}','${IDS.memberB}')`)), '42501');
  assertTest('authenticated_blocked_private_helper', rPrivAuth.ok, rPrivAuth.detail);
  const rPrivSvc = await expectError(() => execAs('service_role', null, () => db.query(`SELECT private.create_or_get_direct_conversation('${IDS.memberA}','${IDS.memberB}')`)), '42501');
  assertTest('service_role_blocked_private_helper', rPrivSvc.ok, rPrivSvc.detail);

  // 2) Trusted-contact identity privacy (outgoing pending HIDDEN from requester!)
  const msgReal = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT public.request_trusted_contact_by_email('b@example.test') AS m`)).rows[0].m);
  const msgFake = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT public.request_trusted_contact_by_email('nobody@example.test') AS m`)).rows[0].m);
  assertTest('trusted_contact_email_generic_response', msgReal === msgFake, msgReal);

  const aOutgoingRpc = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT * FROM public.list_my_trusted_contacts()`)).rows);
  const aOutgoingTable = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT * FROM public.trusted_contacts`)).rows);
  assertTest('outgoing_pending_hidden_in_rpc_and_table', aOutgoingRpc.length === 0 && aOutgoingTable.length === 0, JSON.stringify({ rpc: aOutgoingRpc.length, tbl: aOutgoingTable.length }));

  const rDirectInsertTc = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.trusted_contacts (requester_id, recipient_id, status) VALUES ('${IDS.memberA}','${IDS.memberC}','pending')`)), '42501');
  assertTest('direct_trusted_contact_insert_revoked', rDirectInsertTc.ok, rDirectInsertTc.detail);

  const rAPending = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`SELECT public.start_direct_conversation('${IDS.memberB}')`)), '42501');
  assertTest('pending_trusted_contact_cannot_chat', rAPending.ok, rAPending.detail);

  // Recipient B sees incoming request; rejects -> A still cannot see rejected row!
  const bIncoming = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT * FROM public.list_my_trusted_contacts()`)).rows);
  assertTest('recipient_b_sees_incoming_no_email', bIncoming.length === 1 && bIncoming[0].direction === 'incoming' && !('email' in bIncoming[0]));
  await execAs('authenticated', IDS.memberB, () => db.query(`SELECT public.reject_trusted_contact_request($1)`, [bIncoming[0].id]));
  const aRejectedRpc = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT * FROM public.list_my_trusted_contacts()`)).rows);
  const aRejectedTbl = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT * FROM public.trusted_contacts`)).rows);
  assertTest('rejected_request_hidden_from_requester', aRejectedRpc.length === 0 && aRejectedTbl.length === 0);

  // Re-request & accept
  await execAs('authenticated', IDS.memberA, () => db.query(`SELECT public.request_trusted_contact_by_email('b@example.test')`));
  await execAs('authenticated', IDS.memberB, () => db.query(`SELECT public.accept_trusted_contact_request($1)`, [bIncoming[0].id]));

  const aAccepted = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT peer_id, status FROM public.list_my_trusted_contacts()`)).rows);
  assertTest('mutual_acceptance_reveals_trusted_contact', aAccepted.length === 1 && aAccepted[0].peer_id === IDS.memberB && aAccepted[0].status === 'accepted');

  const aDir = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT id FROM public.circle_directory ORDER BY id`)).rows.map((r) => r.id));
  assertTest('circle_directory_self_and_friend_only', aDir.length === 2 && aDir.includes(IDS.memberA) && aDir.includes(IDS.memberB) && !aDir.includes(IDS.memberC));

  // 3) shared_locations: partner-only sharing MUST NOT include ordinary trusted friend B!
  const bLocPartnerOnly = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT id, location_settings FROM public.shared_locations WHERE id = $1`, [IDS.memberA])).rows);
  const adminLocPartnerOnly = await execAs('authenticated', IDS.admin, async () => (await db.query(`SELECT id FROM public.shared_locations WHERE id = $1`, [IDS.memberA])).rows);
  assertTest('shared_locations_partner_only_excludes_trusted_friend_and_admin', bLocPartnerOnly.length === 0 && adminLocPartnerOnly.length === 0, JSON.stringify({ b: bLocPartnerOnly.length, admin: adminLocPartnerOnly.length }));

  // Make D a trusted friend of A (NOT partner): D has audience='partner_and_admin'
  await execAs('authenticated', IDS.memberA, () => db.query(`SELECT public.request_trusted_contact_by_email('d@example.test')`));
  const dInc = await execAs('authenticated', IDS.memberD, async () => (await db.query(`SELECT id FROM public.list_my_trusted_contacts()`)).rows[0].id);
  await execAs('authenticated', IDS.memberD, () => db.query(`SELECT public.accept_trusted_contact_request($1)`, [dInc]));
  const aSeesDLoc = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT id FROM public.shared_locations WHERE id = $1`, [IDS.memberD])).rows);
  const adminSeesDLoc = await execAs('authenticated', IDS.admin, async () => (await db.query(`SELECT id, location_settings FROM public.shared_locations WHERE id = $1`, [IDS.memberD])).rows);
  assertTest(
    'shared_locations_partner_and_admin_allows_admin_not_friend_and_strips_coords',
    aSeesDLoc.length === 0 && adminSeesDLoc.length === 1 && !('coordinates' in adminSeesDLoc[0].location_settings),
    JSON.stringify({ a: aSeesDLoc.length, admin: adminSeesDLoc })
  );

  // 4) Member A starts DM with Member B (deduplicated) + sends message + attachment ownership checks
  const convAB1 = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT public.start_direct_conversation('${IDS.memberB}') AS id`)).rows[0].id);
  const convAB2 = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT public.start_direct_conversation('${IDS.memberB}') AS id`)).rows[0].id);
  const convBA = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT public.start_direct_conversation('${IDS.memberA}') AS id`)).rows[0].id);
  assertTest('dedup_direct_conversation_AB', convAB1 === convAB2 && convAB1 === convBA);

  const msg1 = await execAs('authenticated', IDS.memberA, async () => (await db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'Hello B!') RETURNING id`, [convAB1, IDS.memberA])).rows[0].id);
  const attPath = `${IDS.memberA}/123_photo.jpg`;
  const memPath = `${IDS.memberA}/secret_memory.jpg`;
  const bFilePath = `${IDS.memberB}/b_private.jpg`;
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments', $1, $2, $3)`, [attPath, IDS.memberA, IDS.memberA]));
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments', $1, $2, $3)`, [memPath, IDS.memberA, IDS.memberA]));
  await execAs('authenticated', IDS.memberB, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments', $1, $2, $3)`, [bFilePath, IDS.memberB, IDS.memberB]));

  // Cross-user and nonexistent file references rejected on BOTH attachments AND memories (strict SQLSTATE 42501)!
  const rAttCross = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.attachments (message_id, uploaded_by, file_path, file_type) VALUES ($1,$2,$3,'image')`, [msg1, IDS.memberA, bFilePath])), '42501');
  const rAttMissing = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.attachments (message_id, uploaded_by, file_path, file_type) VALUES ($1,$2,'${IDS.memberA}/missing.jpg','image')`, [msg1, IDS.memberA])), '42501');
  const rMemCross = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility) VALUES ($1,'image',$2,'private')`, [IDS.memberA, bFilePath])), '42501');
  const rMemRawUrl = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility) VALUES ($1,'image','https://proj.supabase.co/storage/v1/object/authenticated/attachments/${bFilePath}','private')`, [IDS.memberA])), '42501');
  assertTest(
    'storage_ownership_blocks_cross_user_missing_and_raw_storage_url',
    rAttCross.ok && rAttMissing.ok && rMemCross.ok && rMemRawUrl.ok,
    JSON.stringify({ attCross: rAttCross.detail, attMiss: rAttMissing.detail, memCross: rMemCross.detail, memRaw: rMemRawUrl.detail })
  );

  // Valid upload & link succeeds AND does NOT automatically create a memory row
  const msgAtt = await execAs('authenticated', IDS.memberA, async () => (await db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'') RETURNING id`, [convAB1, IDS.memberA])).rows[0].id);
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.attachments (message_id, uploaded_by, file_path, file_type) VALUES ($1,$2,$3,'image')`, [msgAtt, IDS.memberA, attPath]));
  const pAtt = (await db.query(`SELECT last_message FROM public.conversations WHERE id = $1`, [convAB1])).rows[0].last_message;
  assertTest('preview_attachment_only', pAtt === '[Attached image]', pAtt);
  const memCountAfterChatAtt = Number((await db.query(`SELECT count(*) AS c FROM public.memories`)).rows[0].c);
  assertTest('sending_chat_attachment_creates_no_memory', memCountAfterChatAtt === 0, `count=${memCountAfterChatAtt}`);

  // Recipient B cannot save A's chat attachment path into B's own memories
  const rBStealAttMem = await expectError(() => execAs('authenticated', IDS.memberB, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility) VALUES ($1,'image',$2,'private')`, [IDS.memberB, attPath])), '42501');
  assertTest('recipient_cannot_save_senders_attachment_as_memory', rBStealAttMem.ok, rBStealAttMem.detail);

  // Also test message immutability & preview edit/delete
  const rModSender = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`UPDATE public.messages SET sender_id = $1 WHERE id = $2`, [IDS.memberB, msg1])), '42501');
  assertTest('cannot_modify_message_sender_id', rModSender.ok, rModSender.detail);

  const msg2 = await execAs('authenticated', IDS.memberB, async () => (await db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'Reply') RETURNING id`, [convAB1, IDS.memberB])).rows[0].id);
  await execAs('authenticated', IDS.memberB, () => db.query(`UPDATE public.messages SET text = 'Edited reply', is_edited = true, updated_at = now() WHERE id = $1`, [msg2]));
  assertTest('preview_updates_on_edit', (await db.query(`SELECT last_message FROM public.conversations WHERE id = $1`, [convAB1])).rows[0].last_message === 'Edited reply');
  await execAs('authenticated', IDS.memberB, () => db.query(`DELETE FROM public.messages WHERE id = $1`, [msg2]));
  assertTest('preview_reverts_on_delete', (await db.query(`SELECT last_message FROM public.conversations WHERE id = $1`, [convAB1])).rows[0].last_message === '[Attached image]');

  // Valid private memory (OMITTING visibility to verify DB default 'private'!) & private calendar event
  const defaultMemRow = await execAs('authenticated', IDS.memberA, async () => (await db.query(`INSERT INTO public.memories (uploaded_by, type, url) VALUES ($1,'image',$2) RETURNING id, visibility`, [IDS.memberA, memPath])).rows[0]);
  const privateMemId = defaultMemRow.id;
  assertTest('memory_insert_omitting_visibility_defaults_to_private', defaultMemRow.visibility === 'private', String(defaultMemRow.visibility));
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.calendar_events (owner_id, title, visibility) VALUES ($1,'Private Event','private')`, [IDS.memberA]));

  // Unauthorized storage upload into another user's folder or nested path MUST fail with SQLSTATE 42501
  const rStorOtherFolder = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments', $1, $2, $3)`, [`${IDS.memberB}/spoof.jpg`, IDS.memberA, IDS.memberA])), '42501');
  const rStorNested = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments', $1, $2, $3)`, [`${IDS.memberA}/nested/file.jpg`, IDS.memberA, IDS.memberA])), '42501');
  assertTest(
    'unauthorized_storage_uploads_rejected_42501',
    rStorOtherFolder.ok && rStorNested.ok,
    JSON.stringify({ otherFolder: rStorOtherFolder.detail, nested: rStorNested.detail })
  );

  // Verify private memory + storage object are strictly private to A (invisible to trusted friends B/D, unrelated C, and Admin)
  const privMemB = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [privateMemId])).rows);
  const privStorB = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT name FROM storage.objects WHERE name = $1`, [memPath])).rows);
  const privMemD = await execAs('authenticated', IDS.memberD, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [privateMemId])).rows);
  const privMemC = await execAs('authenticated', IDS.memberC, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [privateMemId])).rows);
  const privMemAdmin = await execAs('authenticated', IDS.admin, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [privateMemId])).rows);
  assertTest(
    'private_memory_invisible_to_friends_unrelated_and_admin',
    privMemB.length === 0 && privStorB.length === 0 && privMemD.length === 0 && privMemC.length === 0 && privMemAdmin.length === 0,
    JSON.stringify({ b: privMemB.length, bStor: privStorB.length, d: privMemD.length, c: privMemC.length, admin: privMemAdmin.length })
  );

  // Group-scoped memories: create Group AB containing ONLY A and B (D is accepted trusted contact of A, NOT in Group AB)
  const groupMemPath = `${IDS.memberA}/group_ab_memory.jpg`;
  const dMemPath = `${IDS.memberD}/d_group_attempt.jpg`;
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments', $1, $2, $3)`, [groupMemPath, IDS.memberA, IDS.memberA]));
  await execAs('authenticated', IDS.memberD, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments', $1, $2, $3)`, [dMemPath, IDS.memberD, IDS.memberD]));
  const groupAB = (await db.query(`INSERT INTO public.conversations (type, name, created_by) VALUES ('group','Group AB',$1) RETURNING id`, [IDS.memberA])).rows[0].id;
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.conversation_participants (conversation_id, user_id, role) VALUES ($1,$2,'admin'),($1,$3,'member')`, [groupAB, IDS.memberA, IDS.memberB]));

  // Invalid group/non-group shared_conversation_id combinations MUST fail with exact SQLSTATE 42501
  const rGrpNull = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility, shared_conversation_id) VALUES ($1,'image',$2,'group',NULL)`, [IDS.memberA, groupMemPath])), '42501');
  const rGrpDirect = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility, shared_conversation_id) VALUES ($1,'image',$2,'group',$3)`, [IDS.memberA, groupMemPath, convAB1])), '42501');
  const rGrpOutsider = await expectError(() => execAs('authenticated', IDS.memberD, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility, shared_conversation_id) VALUES ($1,'image',$2,'group',$3)`, [IDS.memberD, dMemPath, groupAB])), '42501');
  const rPrivWithGrp = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility, shared_conversation_id) VALUES ($1,'image',$2,'private',$3)`, [IDS.memberA, groupMemPath, groupAB])), '42501');
  const rPartnerWithGrp = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility, shared_conversation_id) VALUES ($1,'image',$2,'partner',$3)`, [IDS.memberA, groupMemPath, groupAB])), '42501');
  const rCircleWithGrp = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility, shared_conversation_id) VALUES ($1,'image',$2,'circle',$3)`, [IDS.memberA, groupMemPath, groupAB])), '42501');
  const rUpdDirectGrp = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`UPDATE public.memories SET visibility = 'group', shared_conversation_id = $1 WHERE id = $2`, [convAB1, privateMemId])), '42501');
  const rUpdNullGrp = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`UPDATE public.memories SET visibility = 'group', shared_conversation_id = NULL WHERE id = $1`, [privateMemId])), '42501');
  const rUpdMemOwner = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`UPDATE public.memories SET uploaded_by = $1 WHERE id = $2`, [IDS.memberB, privateMemId])), '42501');
  assertTest(
    'invalid_memory_group_scoping_and_owner_change_rejected_42501',
    rGrpNull.ok && rGrpDirect.ok && rGrpOutsider.ok && rPrivWithGrp.ok && rPartnerWithGrp.ok && rCircleWithGrp.ok && rUpdDirectGrp.ok && rUpdNullGrp.ok && rUpdMemOwner.ok,
    JSON.stringify({
      grpNull: rGrpNull.detail, grpDirect: rGrpDirect.detail, grpOut: rGrpOutsider.detail,
      privGrp: rPrivWithGrp.detail, partnerGrp: rPartnerWithGrp.detail, circleGrp: rCircleWithGrp.detail,
      updDirect: rUpdDirectGrp.detail, updNull: rUpdNullGrp.detail, updOwner: rUpdMemOwner.detail,
    })
  );

  // Valid group-scoped memory: B (in Group AB) sees it + storage file; trusted contact D (NOT in Group AB), C, and Admin see 0 rows!
  const groupMemId = await execAs('authenticated', IDS.memberA, async () => (await db.query(`INSERT INTO public.memories (uploaded_by, type, url, visibility, shared_conversation_id) VALUES ($1,'image',$2,'group',$3) RETURNING id`, [IDS.memberA, groupMemPath, groupAB])).rows[0].id);
  const gMemB = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [groupMemId])).rows);
  const gStorB = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT name FROM storage.objects WHERE name = $1`, [groupMemPath])).rows);
  const gMemD = await execAs('authenticated', IDS.memberD, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [groupMemId])).rows);
  const gStorD = await execAs('authenticated', IDS.memberD, async () => (await db.query(`SELECT name FROM storage.objects WHERE name = $1`, [groupMemPath])).rows);
  const gMemC = await execAs('authenticated', IDS.memberC, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [groupMemId])).rows);
  const gMemAdmin = await execAs('authenticated', IDS.admin, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [groupMemId])).rows);
  const gStorAdmin = await execAs('authenticated', IDS.admin, async () => (await db.query(`SELECT name FROM storage.objects WHERE name = $1`, [groupMemPath])).rows);
  assertTest(
    'group_memory_visible_only_to_group_members_not_unrelated_trusted_contacts',
    gMemB.length === 1 && gStorB.length === 1 && gMemD.length === 0 && gStorD.length === 0 && gMemC.length === 0 && gMemAdmin.length === 0 && gStorAdmin.length === 0,
    JSON.stringify({ b: gMemB.length, bStor: gStorB.length, d: gMemD.length, dStor: gStorD.length, c: gMemC.length, admin: gMemAdmin.length, adminStor: gStorAdmin.length })
  );

  // 5) Member C & Non-Participant Admin isolation
  const cMsgs = await execAs('authenticated', IDS.memberC, async () => (await db.query(`SELECT * FROM public.messages`)).rows);
  const cStor = await execAs('authenticated', IDS.memberC, async () => (await db.query(`SELECT * FROM storage.objects WHERE bucket_id = 'attachments'`)).rows);
  const cEvents = await execAs('authenticated', IDS.memberC, async () => (await db.query(`SELECT * FROM public.calendar_events`)).rows);
  assertTest('member_c_isolated', cMsgs.length === 0 && cStor.length === 0 && cEvents.length === 0);

  const rAdminJoin = await expectError(() => execAs('authenticated', IDS.admin, () => db.query(`INSERT INTO public.conversation_participants (conversation_id, user_id) VALUES ($1,$2)`, [convAB1, IDS.admin])), '42501');
  const adminABMsgs = await execAs('authenticated', IDS.admin, async () => (await db.query(`SELECT * FROM public.messages WHERE conversation_id = $1`, [convAB1])).rows);
  const adminABStor = await execAs('authenticated', IDS.admin, async () => (await db.query(`SELECT name FROM storage.objects WHERE name IN ($1,$2)`, [attPath, memPath])).rows);
  const adminAEvents = await execAs('authenticated', IDS.admin, async () => (await db.query(`SELECT * FROM public.calendar_events WHERE owner_id = $1`, [IDS.memberA])).rows);
  assertTest('non_participant_admin_isolated', rAdminJoin.ok && adminABMsgs.length === 0 && adminABStor.length === 0 && adminAEvents.length === 0, rAdminJoin.detail);

  // Member A -> Admin chat with attachment works cleanly AND creates 0 automatic memories
  const convAAdmin = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT public.start_admin_conversation() AS id`)).rows[0].id);
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'Hi Admin')`, [convAAdmin, IDS.memberA]));
  const adminAttPath = `${IDS.memberA}/admin_chat_doc.jpg`;
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments', $1, $2, $3)`, [adminAttPath, IDS.memberA, IDS.memberA]));
  const memCountBeforeAdminAtt = Number((await db.query(`SELECT count(*) AS c FROM public.memories`)).rows[0].c);
  const msgAdminAtt = await execAs('authenticated', IDS.memberA, async () => (await db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'') RETURNING id`, [convAAdmin, IDS.memberA])).rows[0].id);
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.attachments (message_id, uploaded_by, file_path, file_type) VALUES ($1,$2,$3,'image')`, [msgAdminAtt, IDS.memberA, adminAttPath]));
  const memCountAfterAdminAtt = Number((await db.query(`SELECT count(*) AS c FROM public.memories`)).rows[0].c);
  await execAs('authenticated', IDS.admin, () => db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'Hi A')`, [convAAdmin, IDS.admin]));
  const aPeers = await execAs('authenticated', IDS.memberA, async () => (await db.query(`SELECT * FROM public.list_my_conversation_peers() WHERE conversation_id = $1`, [convAAdmin])).rows);
  assertTest('member_a_admin_chat_works_without_email_or_auto_memory', aPeers.length === 1 && aPeers[0].role === 'admin' && !('email' in aPeers[0]) && memCountAfterAdminAtt === memCountBeforeAdminAtt);

  // 6) REMOVING trusted contact stops continued friend-to-friend messaging UNLESS couple connection remains!
  await execAs('authenticated', IDS.memberA, () => db.query(`DELETE FROM public.trusted_contacts WHERE id = $1`, [bIncoming[0].id]));
  const rSendAfterRemove = await expectError(() => execAs('authenticated', IDS.memberB, () => db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'After removal')`, [convAB1, IDS.memberB])), '42501');
  const editResAfterRemove = await execAs('authenticated', IDS.memberA, () => db.query(`UPDATE public.messages SET text = 'Edit after removal', is_edited = true WHERE id = $1 RETURNING id`, [msg1]));
  const msg1AfterAttempt = (await db.query(`SELECT text FROM public.messages WHERE id = $1`, [msg1])).rows[0].text;
  const rAttAfterRemove = await expectError(() => execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.attachments (message_id, uploaded_by, file_path, file_type) VALUES ($1,$2,$3,'image')`, [msg1, IDS.memberA, attPath])), '42501');
  const rReactAfterRemove = await expectError(() => execAs('authenticated', IDS.memberB, () => db.query(`INSERT INTO public.message_reactions (message_id, user_id, emoji) VALUES ($1,$2,'❤️')`, [msg1, IDS.memberB])), '42501');
  assertTest(
    'removed_trusted_contact_cannot_send_edit_attach_or_react',
    rSendAfterRemove.ok && editResAfterRemove.rows.length === 0 && msg1AfterAttempt === 'Hello B!' && rAttAfterRemove.ok && rReactAfterRemove.ok,
    JSON.stringify({ send: rSendAfterRemove.detail, editRows: editResAfterRemove.rows.length, text: msg1AfterAttempt, att: rAttAfterRemove.detail, react: rReactAfterRemove.detail })
  );

  // Establish couple_connections ('connected') between A and B -> BOTH messaging AND partner shared_locations resume!
  await db.query(`INSERT INTO public.couple_connections (user1_id, user2_id, invite_code, status) VALUES ($1,$2,'COUPLE-TEST','connected')`, [IDS.memberA, IDS.memberB]);
  await execAs('authenticated', IDS.memberB, () => db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'Still connected as partner!')`, [convAB1, IDS.memberB]));
  const bLocAsPartner = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT id, location_settings FROM public.shared_locations WHERE id = $1`, [IDS.memberA])).rows);
  assertTest('couple_partner_connection_allows_messaging_and_partner_location', bLocAsPartner.length === 1 && !('coordinates' in bLocAsPartner[0].location_settings), JSON.stringify(bLocAsPartner));

  // Even after becoming couple partners, A's private memory remains invisible to B!
  const privMemBPartner = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [privateMemId])).rows);
  assertTest('private_memory_remains_hidden_from_partner', privMemBPartner.length === 0);

  // 7) Blocking revokes couple connection too and stops messaging, reactions, attachments, storage reads & group memory reads!
  await execAs('authenticated', IDS.memberA, () => db.query(`INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES ($1,$2)`, [IDS.memberA, IDS.memberB]));
  const rSendBlocked = await expectError(() => execAs('authenticated', IDS.memberB, () => db.query(`INSERT INTO public.messages (conversation_id, sender_id, text) VALUES ($1,$2,'Blocked')`, [convAB1, IDS.memberB])), '42501');
  const bStorBlocked = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT name FROM storage.objects WHERE name = $1`, [attPath])).rows);
  const gMemBBlocked = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT id FROM public.memories WHERE id = $1`, [groupMemId])).rows);
  const gStorBBlocked = await execAs('authenticated', IDS.memberB, async () => (await db.query(`SELECT name FROM storage.objects WHERE name = $1`, [groupMemPath])).rows);
  assertTest(
    'block_stops_messaging_storage_and_group_memory_reads',
    rSendBlocked.ok && bStorBlocked.length === 0 && gMemBBlocked.length === 0 && gStorBBlocked.length === 0,
    JSON.stringify({ send: rSendBlocked.detail, attStor: bStorBlocked.length, gMem: gMemBBlocked.length, gStor: gStorBBlocked.length })
  );

  // 8) Suspended user blocked from chat & storage (strict SQLSTATE 42501)
  const rSuspChat = await expectError(() => execAs('authenticated', IDS.suspended, () => db.query(`SELECT public.start_admin_conversation()`)), '42501');
  const rSuspStor = await expectError(() => execAs('authenticated', IDS.suspended, () => db.query(`INSERT INTO storage.objects (bucket_id, name, owner, owner_id) VALUES ('attachments','${IDS.suspended}/s.jpg','${IDS.suspended}','${IDS.suspended}')`)), '42501');
  assertTest('suspended_user_blocked', rSuspChat.ok && rSuspStor.ok, JSON.stringify({ chat: rSuspChat.detail, stor: rSuspStor.detail }));

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\n=== PGLITE ISOLATED POSTGRES TEST RESULTS: ${passed}/${results.length} PASSED, ${failed} FAILED ===`);
  for (const r of results) {
    console.log(`${r.passed ? 'PASS' : 'FAIL'} | ${r.name}${r.detail ? ` (${r.detail})` : ''}`);
  }
  await db.close();
  if (failed > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
