-- Audit 2026-12-10, finding #5: pin search_path to '' on the remaining functions that
-- still used search_path = public. Every body already schema-qualifies its objects
-- (public.profiles, public.wms_current_role(), auth.uid()) or uses pg_catalog
-- built-ins only, so behaviour is unchanged; ALTER keeps each body and its grants.

begin;

alter function public.wms_current_role() set search_path = '';
alter function public.wms_is_admin() set search_path = '';
alter function public.wms_can_operate() set search_path = '';
alter function public.wms_create_profile_for_auth_user() set search_path = '';
alter function public.wms_set_updated_at() set search_path = '';

commit;
