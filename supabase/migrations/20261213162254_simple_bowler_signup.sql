-- Isolated review only: hold the four-field signup profile outside Auth until email is confirmed.
begin;

create table sa_private.bowler_signup_drafts (
  draft_hash text primary key check (draft_hash ~ '^[0-9a-f]{64}$'),
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  full_name text not null check (char_length(btrim(full_name)) between 1 and 80 and full_name !~ '[[:cntrl:]]'),
  usbc text not null check (usbc ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
  expires_at timestamptz not null
);
alter table sa_private.bowler_signup_drafts enable row level security;
revoke all on sa_private.bowler_signup_drafts from public, anon, authenticated, service_role;
create index bowler_signup_drafts_expiry_idx on sa_private.bowler_signup_drafts(expires_at);

create function sa_private.prepare_bowler_signup(
  p_draft_hash text, p_email_hash text, p_full_name text, p_usbc text,
  p_global_hash text, p_address_hash text, p_email_limit_hash text
) returns boolean language plpgsql security definer set search_path='' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_window bigint := floor(extract(epoch from v_now)/60);
begin
  if not coalesce(p_draft_hash ~ '^[0-9a-f]{64}$' and p_email_hash ~ '^[0-9a-f]{64}$'
      and p_global_hash ~ '^[0-9a-f]{64}$' and p_address_hash ~ '^[0-9a-f]{64}$'
      and p_email_limit_hash ~ '^[0-9a-f]{64}$'
      and char_length(btrim(p_full_name)) between 1 and 80 and p_full_name !~ '[[:cntrl:]]'
      and p_usbc ~ '^[A-Z0-9][A-Z0-9-]{2,31}$', false) then return false; end if;
  delete from sa_private.usbc_login_limits where window_minute < v_window-2;
  if not sa_private.consume_usbc_login_limit(v_window,'global',decode(p_global_hash,'hex'),80)
    or not sa_private.consume_usbc_login_limit(v_window,'address',decode(p_address_hash,'hex'),12)
    or not sa_private.consume_usbc_login_limit(v_window,'number',decode(p_email_limit_hash,'hex'),4)
  then return false; end if;
  delete from sa_private.bowler_signup_drafts where expires_at <= v_now;
  insert into sa_private.bowler_signup_drafts(draft_hash,email_hash,full_name,usbc,expires_at)
  values(p_draft_hash,p_email_hash,btrim(p_full_name),p_usbc,v_now+interval '24 hours')
  on conflict (draft_hash) do nothing;
  return found;
end;
$$;

create function public.sa_prepare_bowler_signup(
  p_draft_hash text, p_email_hash text, p_full_name text, p_usbc text,
  p_global_hash text, p_address_hash text, p_email_limit_hash text
) returns boolean language sql security invoker set search_path='' as $$
  select sa_private.prepare_bowler_signup(p_draft_hash,p_email_hash,p_full_name,p_usbc,
    p_global_hash,p_address_hash,p_email_limit_hash);
$$;
revoke all on function public.sa_prepare_bowler_signup(text,text,text,text,text,text,text),
  sa_private.prepare_bowler_signup(text,text,text,text,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.sa_prepare_bowler_signup(text,text,text,text,text,text,text),
  sa_private.prepare_bowler_signup(text,text,text,text,text,text,text) to service_role;

-- Metadata is only an opaque opt-in reference. The same email must be confirmed
-- by Auth, and the short-lived private draft can be consumed only once.
create function sa_private.complete_bowler_signup()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  v_draft text;
  v_signup record;
begin
  if old.email_confirmed_at is not null or new.email_confirmed_at is null
      or new.email is null or coalesce(new.is_anonymous,false) then return new; end if;
  v_draft := new.raw_user_meta_data ->> 'sa_bowler_signup_draft';
  if not coalesce(v_draft ~ '^[0-9a-f]{64}$',false) then return new; end if;
  delete from sa_private.bowler_signup_drafts
  where draft_hash = encode(sha256(convert_to(v_draft,'UTF8')),'hex')
    and email_hash = encode(sha256(convert_to(lower(btrim(new.email)),'UTF8')),'hex')
    and expires_at > clock_timestamp()
  returning full_name,usbc into v_signup;
  if found then
    insert into public.sa_bowler_profile(user_id,display_name,usbc_claim)
    values(new.id,v_signup.full_name,v_signup.usbc)
    on conflict (user_id) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function sa_private.complete_bowler_signup() from public,anon,authenticated,service_role;
create trigger complete_sideaction_bowler_signup after update of email_confirmed_at on auth.users
for each row when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
execute function sa_private.complete_bowler_signup();

commit;
