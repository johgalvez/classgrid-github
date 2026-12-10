-- ClassGrid on Supabase — run this once in Supabase → SQL Editor → New query → Run.
-- Safe to run again: it only creates what is missing and replaces the functions and policies.

-- 1. Who may use ClassGrid --------------------------------------------------
-- The first Google account that signs in becomes the OWNER.
-- Everyone after that joins as VIEWER (read the schedule, send availability requests).
-- The owner promotes people to EDITOR on the Members page (members.html).
create table if not exists public.cg_members (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  email      text not null,
  name       text,
  avatar_url text,
  role       text not null default 'viewer' check (role in ('owner','editor','viewer')),
  created_at timestamptz not null default now()
);

-- 2. All ClassGrid data, stored as documents (collection + id + JSON) ---------
--   app/state      the whole schedule (colleges, faculty, rooms, classes …)
--   access/roles   ClassGrid roles per account (dean, department head, teacher …)
--   audit/*        change history       versions/*   published versions
--   requests/*     availability requests branding/*   report headers and footers
create table if not exists public.cg_docs (
  collection text not null,
  id         text not null,
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (collection, id)
);

-- 3. Settings. allowed_domain: leave '' to let any Google account join as a viewer,
--    or set your school's domain so only those accounts can join, e.g.:
--    update public.cg_config set value = 'ncf.edu.ph' where key = 'allowed_domain';
create table if not exists public.cg_config (key text primary key, value text not null default '');
insert into public.cg_config (key, value) values ('allowed_domain', '') on conflict (key) do nothing;

-- 4. Helper functions --------------------------------------------------------
create or replace function public.cg_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.cg_members where user_id = auth.uid()
$$;

create or replace function public.cg_join() returns text
language plpgsql security definer set search_path = public as $$
declare r text; em text; nm text; av text; dom text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select u.email,
         coalesce(u.raw_user_meta_data->>'full_name', u.raw_user_meta_data->>'name', u.email),
         u.raw_user_meta_data->>'avatar_url'
    into em, nm, av from auth.users u where u.id = auth.uid();
  select role into r from public.cg_members where user_id = auth.uid();
  if r is not null then
    update public.cg_members set email = em, name = nm, avatar_url = av where user_id = auth.uid();
    return r;
  end if;
  select value into dom from public.cg_config where key = 'allowed_domain';
  if coalesce(dom, '') <> '' and lower(split_part(em, '@', 2)) <> lower(dom) then
    return 'denied';
  end if;
  perform pg_advisory_xact_lock(724411);
  r := case when exists (select 1 from public.cg_members where role = 'owner') then 'viewer' else 'owner' end;
  insert into public.cg_members (user_id, email, name, avatar_url, role) values (auth.uid(), em, nm, av, r);
  return r;
end $$;

revoke all on function public.cg_join() from public, anon;
grant execute on function public.cg_join() to authenticated;
grant execute on function public.cg_role() to authenticated;

-- 5. Row-level security --------------------------------------------------------
alter table public.cg_members enable row level security;
alter table public.cg_docs    enable row level security;
alter table public.cg_config  enable row level security;   -- no policies: only the functions read it

drop policy if exists cg_members_read   on public.cg_members;
drop policy if exists cg_members_update on public.cg_members;
drop policy if exists cg_members_delete on public.cg_members;
create policy cg_members_read   on public.cg_members for select to authenticated using (public.cg_role() is not null);
create policy cg_members_update on public.cg_members for update to authenticated
  using (public.cg_role() = 'owner') with check (public.cg_role() = 'owner');
create policy cg_members_delete on public.cg_members for delete to authenticated
  using (public.cg_role() = 'owner' and user_id <> auth.uid());

drop policy if exists cg_docs_read   on public.cg_docs;
drop policy if exists cg_docs_insert on public.cg_docs;
drop policy if exists cg_docs_update on public.cg_docs;
drop policy if exists cg_docs_delete on public.cg_docs;
create policy cg_docs_read on public.cg_docs for select to authenticated using (public.cg_role() is not null);
-- owner: everything · editor: everything except ClassGrid roles · any member: availability requests
create policy cg_docs_insert on public.cg_docs for insert to authenticated with check (
  public.cg_role() = 'owner'
  or (public.cg_role() = 'editor' and collection <> 'access')
  or (collection = 'requests' and public.cg_role() is not null));
create policy cg_docs_update on public.cg_docs for update to authenticated
  using (
    public.cg_role() = 'owner'
    or (public.cg_role() = 'editor' and collection <> 'access')
    or (collection = 'requests' and public.cg_role() is not null))
  with check (
    public.cg_role() = 'owner'
    or (public.cg_role() = 'editor' and collection <> 'access')
    or (collection = 'requests' and public.cg_role() is not null));
create policy cg_docs_delete on public.cg_docs for delete to authenticated using (
  public.cg_role() = 'owner'
  or (public.cg_role() = 'editor' and collection <> 'access'));

-- 6. Live updates: everyone sees changes without reloading ----------------------
do $$ begin
  alter publication supabase_realtime add table public.cg_docs;
exception when duplicate_object then null; end $$;
