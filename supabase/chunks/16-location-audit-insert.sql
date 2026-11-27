-- ==============================================================================
-- Location Audit Log Insert Policies
-- Run in staging after 15-security-hardening.sql so active users can record
-- their own sharing events and admins can record location view audit events.
-- ==============================================================================

DROP POLICY IF EXISTS "Active users can log own location changes" ON public.location_audit_logs;
DROP POLICY IF EXISTS "Admins can log location view events" ON public.location_audit_logs;

CREATE POLICY "Active users can log own location changes"
ON public.location_audit_logs FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND user_id = (SELECT auth.uid())
  AND action IN ('granted_admin', 'revoked_admin', 'started_sharing', 'stopped_sharing')
);

CREATE POLICY "Admins can log location view events"
ON public.location_audit_logs FOR INSERT TO authenticated
WITH CHECK (
  public.is_active_user()
  AND public.is_admin()
  AND action = 'viewed_by_admin'
);
