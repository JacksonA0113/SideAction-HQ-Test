-- Apply only to an isolated project after the account foundation migration.
-- A result receipt is separate from a USBC number or a person's name.
begin;

create table sa_private.claimable_bowler_results (
  id uuid primary key default gen_random_uuid(),
  director_id uuid not null references auth.users(id) on delete cascade,
  bowler_id uuid references auth.users(id) on delete set null,
  event_ref text not null check (char_length(btrim(event_ref)) between 1 and 80),
  registration_ref text not null check (char_length(btrim(registration_ref)) between 1 and 80),
  event_name text not null check (char_length(btrim(event_name)) between 1 and 120),
  event_date date not null,
  scratch_scores integer[] not null check (cardinality(scratch_scores) between 1 and 30),
  prize_cents integer check (prize_cents between 0 and 999999999),
  claim_hash bytea,
  claim_expires_at timestamptz,
  claimed_at timestamptz,
  unique (director_id, event_ref, registration_ref),
  check (
    (claimed_at is null and bowler_id is null and claim_hash is not null and claim_expires_at is not null)
    or (claimed_at is not null and claim_hash is null and claim_expires_at is null)
  )
);
alter table sa_private.claimable_bowler_results enable row level security;
revoke all on table sa_private.claimable_bowler_results from public, anon, authenticated;
create unique index claimable_bowler_results_hash_idx on sa_private.claimable_bowler_results(claim_hash)
  where claim_hash is not null;
create index claimable_bowler_results_history_idx on sa_private.claimable_bowler_results(bowler_id,event_date desc,id)
  where bowler_id is not null;

create function sa_private.prepare_bowler_result(
  p_event_ref text, p_registration_ref text, p_event_name text, p_event_date date,
  p_scratch_scores integer[], p_prize_cents integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := sa_private.current_account();
  v_code uuid;
  v_expires timestamptz;
  v_claimed timestamptz;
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
  if p_prize_cents is not null and p_prize_cents not between 0 and 999999999 then
    raise exception 'Invalid prize amount' using errcode = '22023';
  end if;
  v_code := gen_random_uuid();
  v_expires := clock_timestamp() + interval '30 days';
  insert into sa_private.claimable_bowler_results as current_result
    (director_id,event_ref,registration_ref,event_name,event_date,scratch_scores,prize_cents,claim_hash,claim_expires_at)
  values(v_actor,btrim(p_event_ref),btrim(p_registration_ref),btrim(p_event_name),p_event_date,p_scratch_scores,p_prize_cents,
    sha256(convert_to(v_code::text,'UTF8')),v_expires)
  on conflict (director_id,event_ref,registration_ref) do update
    set event_name=excluded.event_name, event_date=excluded.event_date, scratch_scores=excluded.scratch_scores,
        prize_cents=excluded.prize_cents,
        claim_hash=case when current_result.claimed_at is null then excluded.claim_hash end,
        claim_expires_at=case when current_result.claimed_at is null then excluded.claim_expires_at end
  returning current_result.claimed_at into v_claimed;
  if v_claimed is not null then
    return jsonb_build_object('status','updated');
  end if;
  return jsonb_build_object('status','ready','code',v_code,'expires_at',v_expires);
end;
$$;

create function sa_private.claim_bowler_result(p_code text) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := sa_private.current_account();
  v_token text;
begin
  if v_actor is null then raise exception 'A confirmed account is required' using errcode = '42501'; end if;
  if p_code is null or char_length(p_code) > 72 then return false; end if;
  v_token := lower(btrim(p_code));
  if v_token !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return false; end if;
  -- One atomic update makes rotation and concurrent claims safe. No claimant or code details are returned.
  update sa_private.claimable_bowler_results
    set bowler_id=v_actor, claimed_at=clock_timestamp(), claim_hash=null, claim_expires_at=null
    where claim_hash=sha256(convert_to(v_token,'UTF8'))
      and claim_expires_at > clock_timestamp() and claimed_at is null;
  return found;
end;
$$;

create function sa_private.my_bowler_history()
returns table(event_name text, event_date date, scratch_scores integer[], prize_cents integer)
language plpgsql stable security definer set search_path = ''
as $$
declare v_actor uuid := sa_private.current_account();
begin
  if v_actor is null then raise exception 'A confirmed account is required' using errcode = '42501'; end if;
  return query select h.event_name,h.event_date,h.scratch_scores,h.prize_cents
    from (
      (select r.id,r.event_name,r.event_date,r.scratch_scores,r.prize_cents
         from sa_private.claimable_bowler_results r where r.bowler_id=v_actor
         order by r.event_date desc,r.id limit 50)
      union all
      (select r.id,r.event_name,r.event_date,r.scratch_scores,null::integer
         from sa_private.registration_results r where r.bowler_id=v_actor
         order by r.event_date desc,r.id limit 50)
    ) h
    order by h.event_date desc,h.id limit 50;
end;
$$;

revoke all on function sa_private.prepare_bowler_result(text,text,text,date,integer[],integer),
  sa_private.claim_bowler_result(text), sa_private.my_bowler_history() from public, anon, authenticated;
grant execute on function sa_private.prepare_bowler_result(text,text,text,date,integer[],integer),
  sa_private.claim_bowler_result(text), sa_private.my_bowler_history() to authenticated;

create function public.sa_prepare_bowler_result(
  p_event_ref text,p_registration_ref text,p_event_name text,p_event_date date,
  p_scratch_scores integer[],p_prize_cents integer default null
) returns jsonb
language sql security invoker set search_path = ''
as $$ select sa_private.prepare_bowler_result(p_event_ref,p_registration_ref,p_event_name,p_event_date,p_scratch_scores,p_prize_cents); $$;
create function public.sa_claim_bowler_result(p_code text) returns boolean
language sql security invoker set search_path = ''
as $$ select sa_private.claim_bowler_result(p_code); $$;
create function public.sa_my_bowler_history()
returns table(event_name text, event_date date, scratch_scores integer[], prize_cents integer)
language sql stable security invoker set search_path = ''
as $$ select * from sa_private.my_bowler_history(); $$;
revoke all on function public.sa_prepare_bowler_result(text,text,text,date,integer[],integer),
  public.sa_claim_bowler_result(text), public.sa_my_bowler_history() from public, anon, authenticated;
grant execute on function public.sa_prepare_bowler_result(text,text,text,date,integer[],integer),
  public.sa_claim_bowler_result(text), public.sa_my_bowler_history() to authenticated;

commit;
