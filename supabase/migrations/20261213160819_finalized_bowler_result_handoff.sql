-- Staging-only private handoff namespace; no live host or public tables are used.
begin;

create table sa_private.finalized_claim_session_owners (
  session_id uuid primary key,
  director_id uuid references auth.users(id) on delete set null
);
alter table sa_private.finalized_claim_session_owners enable row level security;
revoke all on table sa_private.finalized_claim_session_owners from public, anon, authenticated;

alter table sa_private.claimable_bowler_results
  add column finalized_version integer,
  add constraint finalized_result_namespace check (
    (event_ref like 'finalized:%') = (finalized_version is not null)
    and (finalized_version is null or finalized_version > 0)
  ) not valid;

-- Stable registration UUIDs are allocated when guests enter, not inferred from public names.
-- Only the first authorized issuer for an opaque session can issue or correct its entries.
-- The host is responsible for reviewing evidence calculated in the local host app.
create function sa_private.prepare_finalized_bowler_result(
  p_session_id uuid, p_entry_id uuid, p_revision integer, p_event_name text,
  p_event_date date, p_scratch_scores integer[], p_prize_cents integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := sa_private.current_account();
  v_owner uuid;
  v_code uuid := gen_random_uuid();
  v_expires timestamptz := clock_timestamp() + interval '30 days';
  v_claimed timestamptz;
begin
  if sa_private.membership_kind(v_actor) not in ('owner','complimentary','trialing','active') then
    raise exception 'Director membership is required' using errcode = '42501';
  end if;
  if p_session_id is null or p_entry_id is null or p_session_id = p_entry_id
      or p_revision is null or p_revision < 1 or p_event_date is null
      or p_event_name is null or char_length(btrim(p_event_name)) not between 1 and 120
      or p_prize_cents is null or p_prize_cents not between 0 and 999999999
      or p_scratch_scores is null or cardinality(p_scratch_scores) not between 1 and 30
      or array_ndims(p_scratch_scores) <> 1
      or exists (select 1 from unnest(p_scratch_scores) as s(score) where score is null or score not between 0 and 300) then
    raise exception 'Invalid finalized result' using errcode = '22023';
  end if;

  insert into sa_private.finalized_claim_session_owners(session_id,director_id)
    values(p_session_id,v_actor) on conflict (session_id) do nothing;
  select director_id into v_owner from sa_private.finalized_claim_session_owners where session_id=p_session_id;
  if v_owner is distinct from v_actor then
    raise exception 'This finalized session belongs to a different director' using errcode = '42501';
  end if;

  insert into sa_private.claimable_bowler_results as current_result
    (director_id,event_ref,registration_ref,event_name,event_date,scratch_scores,prize_cents,claim_hash,claim_expires_at,finalized_version)
  values(v_actor,'finalized:' || p_session_id::text,p_entry_id::text,btrim(p_event_name),p_event_date,
    p_scratch_scores,p_prize_cents,sha256(convert_to(v_code::text,'UTF8')),v_expires,p_revision)
  on conflict (director_id,event_ref,registration_ref) do update
    set event_name=excluded.event_name, event_date=excluded.event_date, scratch_scores=excluded.scratch_scores,
        prize_cents=excluded.prize_cents, finalized_version=excluded.finalized_version,
        claim_hash=case when current_result.claimed_at is null then excluded.claim_hash end,
        claim_expires_at=case when current_result.claimed_at is null then excluded.claim_expires_at end
    where current_result.finalized_version < excluded.finalized_version
      or (current_result.finalized_version = excluded.finalized_version
        and current_result.event_name = excluded.event_name and current_result.event_date = excluded.event_date
        and current_result.scratch_scores = excluded.scratch_scores and current_result.prize_cents = excluded.prize_cents)
  returning current_result.claimed_at into v_claimed;
  if not found then
    raise exception 'The finalized result is stale or inconsistent' using errcode = '22023';
  end if;
  if v_claimed is not null then return jsonb_build_object('status','updated'); end if;
  return jsonb_build_object('status','ready','code',v_code,'expires_at',v_expires);
end;
$$;
revoke all on function sa_private.prepare_finalized_bowler_result(uuid,uuid,integer,text,date,integer[],integer)
  from public, anon, authenticated;
grant execute on function sa_private.prepare_finalized_bowler_result(uuid,uuid,integer,text,date,integer[],integer)
  to authenticated;

create function public.sa_prepare_finalized_bowler_result(
  p_session_id uuid,p_entry_id uuid,p_revision integer,p_event_name text,p_event_date date,
  p_scratch_scores integer[],p_prize_cents integer
) returns jsonb
language sql security invoker set search_path = ''
as $$
  select sa_private.prepare_finalized_bowler_result(
    p_session_id,p_entry_id,p_revision,p_event_name,p_event_date,p_scratch_scores,p_prize_cents);
$$;
revoke all on function public.sa_prepare_finalized_bowler_result(uuid,uuid,integer,text,date,integer[],integer)
  from public, anon, authenticated;
grant execute on function public.sa_prepare_finalized_bowler_result(uuid,uuid,integer,text,date,integer[],integer)
  to authenticated;

commit;
