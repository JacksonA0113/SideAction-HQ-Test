-- SideAction HQ account/membership foundation. Apply only to an isolated staging project.
begin;
create schema sa_private;
revoke all on schema sa_private from public, anon, authenticated;
grant usage on schema sa_private to authenticated;

create table public.sa_bowler_profile (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 80),
  usbc_claim text check (usbc_claim ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
  link_future_results boolean not null default false
);
alter table public.sa_bowler_profile enable row level security;
revoke all on table public.sa_bowler_profile from public, anon, authenticated;
grant select on public.sa_bowler_profile to authenticated;
grant insert (display_name, usbc_claim, link_future_results), update (display_name, usbc_claim, link_future_results)
  on public.sa_bowler_profile to authenticated;
create policy bowler_profile_self_read on public.sa_bowler_profile for select to authenticated
  using ((select auth.uid()) = user_id and not coalesce((select auth.jwt()->>'is_anonymous') = 'true', false));
create policy bowler_profile_self_create on public.sa_bowler_profile for insert to authenticated
  with check ((select auth.uid()) = user_id and not coalesce((select auth.jwt()->>'is_anonymous') = 'true', false));
create policy bowler_profile_self_edit on public.sa_bowler_profile for update to authenticated
  using ((select auth.uid()) = user_id and not coalesce((select auth.jwt()->>'is_anonymous') = 'true', false))
  with check ((select auth.uid()) = user_id and not coalesce((select auth.jwt()->>'is_anonymous') = 'true', false));

-- Owners are bootstrapped once by a verified project operator, not via any browser RPC.
create table sa_private.owners (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table sa_private.complimentary_directors (
  user_id uuid primary key references auth.users(id) on delete cascade,
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now()
);
create table sa_private.complimentary_audit (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null,
  actor_id uuid not null,
  action text not null check (action in ('grant','revoke')),
  recorded_at timestamptz not null default now()
);
-- Future trusted webhook reconciler only. No customer can write billing entitlements.
create table sa_private.billing_access (
  user_id uuid primary key references auth.users(id) on delete cascade,
  state text not null check (state in ('trialing','active','inactive')),
  expires_at timestamptz not null
);
create table sa_private.verified_bowlers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  usbc_number text not null unique check (usbc_number ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz not null default now()
);
create table sa_private.registration_results (
  id uuid primary key default gen_random_uuid(),
  director_id uuid not null references auth.users(id) on delete cascade,
  bowler_id uuid references auth.users(id) on delete set null,
  event_ref text not null check (char_length(btrim(event_ref)) between 1 and 80),
  registration_ref text not null check (char_length(btrim(registration_ref)) between 1 and 80),
  event_name text not null check (char_length(btrim(event_name)) between 1 and 120),
  event_date date not null,
  scratch_scores integer[] not null check (cardinality(scratch_scores) between 1 and 30),
  unique (director_id, event_ref, registration_ref)
);
create index registration_results_bowler_recent_idx on sa_private.registration_results (bowler_id, event_date desc)
where bowler_id is not null;
alter table sa_private.owners enable row level security;
alter table sa_private.complimentary_directors enable row level security;
alter table sa_private.complimentary_audit enable row level security;
alter table sa_private.billing_access enable row level security;
alter table sa_private.verified_bowlers enable row level security;
alter table sa_private.registration_results enable row level security;
revoke all on all tables in schema sa_private from public, anon, authenticated;

-- Definer functions remain outside exposed API schemas. Explicit authorization stays
-- inside the private routines; only a narrow public invoker wrapper calls each one.
create function sa_private.current_account() returns uuid
language sql stable security definer set search_path = ''
as $$
  select u.id from auth.users u
  where u.id = auth.uid()
    and u.email_confirmed_at is not null
    and not coalesce((auth.jwt()->>'is_anonymous') = 'true', false);
$$;
create function sa_private.membership_kind(p_user_id uuid) returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when p_user_id is null then 'none'
    when exists (select 1 from sa_private.owners where user_id = p_user_id) then 'owner'
    when exists (select 1 from sa_private.complimentary_directors where user_id = p_user_id) then 'complimentary'
    else coalesce((select state from sa_private.billing_access
      where user_id = p_user_id and state in ('trialing','active') and expires_at > now()), 'none')
  end;
$$;
create function sa_private.account_info() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid := sa_private.current_account();
begin
  if v_actor is null then raise exception 'A confirmed account is required' using errcode = '42501'; end if;
  return jsonb_build_object(
    'user_id', v_actor,
    'membership_kind', sa_private.membership_kind(v_actor),
    'verified_usbc', (select usbc_number from sa_private.verified_bowlers where user_id = v_actor)
  );
end;
$$;
create function sa_private.set_complimentary(p_user_id uuid, p_grant boolean) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := sa_private.current_account();
  v_changed boolean;
begin
  if sa_private.membership_kind(v_actor) <> 'owner' then
    raise exception 'Only the owner may manage complimentary memberships' using errcode = '42501';
  end if;
  if p_user_id is null or p_grant is null or not exists
      (select 1 from auth.users where id = p_user_id and email_confirmed_at is not null)
      or exists (select 1 from sa_private.owners where user_id = p_user_id) then
    raise exception 'Choose a confirmed non-owner account' using errcode = '22023';
  end if;
  if p_grant then
    insert into sa_private.complimentary_directors(user_id, granted_by) values(p_user_id, v_actor)
    on conflict(user_id) do nothing;
    v_changed := found;
  else
    delete from sa_private.complimentary_directors where user_id = p_user_id;
    v_changed := found;
  end if;
  if v_changed then
    insert into sa_private.complimentary_audit(subject_id,actor_id,action)
    values(p_user_id, v_actor, case when p_grant then 'grant' else 'revoke' end);
  end if;
  return v_changed;
end;
$$;
create function sa_private.set_verified_usbc(p_user_id uuid, p_usbc_number text) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_actor uuid := sa_private.current_account();
begin
  if sa_private.membership_kind(v_actor) <> 'owner' then
    raise exception 'Only the owner may review a claimed number' using errcode = '42501';
  end if;
  if p_usbc_number is null then
    delete from sa_private.verified_bowlers where user_id = p_user_id;
    return;
  end if;
  if not exists (select 1 from public.sa_bowler_profile p where p.user_id = p_user_id and p.usbc_claim = p_usbc_number) then
    raise exception 'The reviewed number must match the account’s claim' using errcode = '22023';
  end if;
  insert into sa_private.verified_bowlers(user_id, usbc_number, reviewed_by) values (p_user_id, p_usbc_number, v_actor)
  on conflict (user_id) do update set usbc_number = excluded.usbc_number, reviewed_by = v_actor, reviewed_at = now();
end;
$$;
create function sa_private.record_registration_result(
  p_event_ref text, p_registration_ref text, p_event_name text, p_event_date date,
  p_scratch_scores integer[], p_usbc_number text
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := sa_private.current_account();
  v_bowler uuid;
  v_id uuid;
begin
  if sa_private.membership_kind(v_actor) not in ('owner','complimentary','trialing','active') then
    raise exception 'Director membership is required' using errcode = '42501';
  end if;
  if p_scratch_scores is null or cardinality(p_scratch_scores) not between 1 and 30
      or array_ndims(p_scratch_scores) <> 1 or exists (
        select 1 from unnest(p_scratch_scores) s(score) where score is null or score not between 0 and 300
      ) then
    raise exception 'Supply 1–30 whole-number scratch scores from 0 to 300' using errcode = '22023';
  end if;
  if p_usbc_number is not null and p_usbc_number !~ '^[A-Z0-9][A-Z0-9-]{2,31}$' then
    raise exception 'Invalid membership-number format' using errcode = '22023';
  end if;
  select v.user_id into v_bowler
  from sa_private.verified_bowlers v
  join public.sa_bowler_profile p on p.user_id = v.user_id and p.usbc_claim = v.usbc_number
  where v.usbc_number = p_usbc_number and p.link_future_results;
  insert into sa_private.registration_results
    (director_id,bowler_id,event_ref,registration_ref,event_name,event_date,scratch_scores)
    values(v_actor,v_bowler,p_event_ref,p_registration_ref,p_event_name,p_event_date,p_scratch_scores)
    on conflict (director_id,event_ref,registration_ref)
    do update set bowler_id = excluded.bowler_id, event_name = excluded.event_name,
      event_date = excluded.event_date, scratch_scores = excluded.scratch_scores
    returning id into v_id;
  -- An opaque receipt does not indicate whether the submitted number matched a profile.
  return v_id;
end;
$$;
create function sa_private.my_registration_results()
returns table(event_name text, event_date date, scratch_scores integer[])
language plpgsql stable security definer set search_path = ''
as $$
declare v_actor uuid := sa_private.current_account();
begin
  if v_actor is null then raise exception 'A confirmed account is required' using errcode = '42501'; end if;
  return query select r.event_name, r.event_date, r.scratch_scores
  from sa_private.registration_results r where r.bowler_id = v_actor
  order by r.event_date desc, r.id limit 50;
end;
$$;
revoke all on all functions in schema sa_private from public, anon, authenticated;
grant execute on function sa_private.account_info(), sa_private.set_complimentary(uuid, boolean),
  sa_private.set_verified_usbc(uuid, text),
  sa_private.record_registration_result(text,text,text,date,integer[],text),
  sa_private.my_registration_results() to authenticated;

create function public.sa_account_info() returns jsonb
language sql stable security invoker set search_path = ''
as $$ select sa_private.account_info(); $$;
create function public.sa_set_complimentary(p_user_id uuid, p_grant boolean) returns boolean
language sql security invoker set search_path = ''
as $$ select sa_private.set_complimentary(p_user_id, p_grant); $$;
create function public.sa_set_verified_usbc(p_user_id uuid, p_usbc_number text) returns void
language sql security invoker set search_path = ''
as $$ select sa_private.set_verified_usbc(p_user_id, p_usbc_number); $$;
create function public.sa_record_registration_result(
  p_event_ref text,p_registration_ref text,p_event_name text,p_event_date date,
  p_scratch_scores integer[],p_usbc_number text default null
) returns uuid
language sql security invoker set search_path = ''
as $$ select sa_private.record_registration_result(p_event_ref,p_registration_ref,p_event_name,p_event_date,p_scratch_scores,p_usbc_number); $$;
create function public.sa_my_registration_results()
returns table(event_name text, event_date date, scratch_scores integer[])
language sql stable security invoker set search_path = ''
as $$ select * from sa_private.my_registration_results(); $$;
revoke all on function public.sa_account_info(), public.sa_set_complimentary(uuid,boolean),
  public.sa_set_verified_usbc(uuid,text), public.sa_record_registration_result(text,text,text,date,integer[],text),
  public.sa_my_registration_results() from public, anon, authenticated;
grant execute on function public.sa_account_info(), public.sa_set_complimentary(uuid,boolean),
  public.sa_set_verified_usbc(uuid,text), public.sa_record_registration_result(text,text,text,date,integer[],text),
  public.sa_my_registration_results() to authenticated;
commit;
