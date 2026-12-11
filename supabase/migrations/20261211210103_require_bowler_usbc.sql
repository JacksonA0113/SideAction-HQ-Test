-- Require a private USBC number before a bowler account can link or view results.
-- Incomplete profiles from earlier staging previews are kept and can finish setup.
begin;

alter table public.sa_bowler_profile
  add constraint bowler_profile_usbc_required check (usbc_claim is not null) not valid;

create function sa_private.require_bowler_usbc() returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare v_actor uuid := sa_private.current_account();
begin
  if v_actor is null then raise exception 'A confirmed account is required' using errcode = '42501'; end if;
  if not exists (
    select 1 from public.sa_bowler_profile p where p.user_id = v_actor and p.usbc_claim is not null
  ) then
    raise exception 'A USBC number is required to finish bowler setup' using errcode = '42501';
  end if;
  return v_actor;
end;
$$;
revoke all on function sa_private.require_bowler_usbc() from public, anon, authenticated;

create or replace function sa_private.claim_bowler_result(p_code text) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := sa_private.require_bowler_usbc();
  v_token text;
begin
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

create or replace function sa_private.my_bowler_history()
returns table(event_name text, event_date date, scratch_scores integer[], prize_cents integer)
language plpgsql stable security definer set search_path = ''
as $$
declare v_actor uuid := sa_private.require_bowler_usbc();
begin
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

create or replace function sa_private.my_registration_results()
returns table(event_name text, event_date date, scratch_scores integer[])
language plpgsql stable security definer set search_path = ''
as $$
declare v_actor uuid := sa_private.require_bowler_usbc();
begin
  return query select r.event_name, r.event_date, r.scratch_scores
  from sa_private.registration_results r where r.bowler_id = v_actor
  order by r.event_date desc, r.id limit 50;
end;
$$;

commit;
