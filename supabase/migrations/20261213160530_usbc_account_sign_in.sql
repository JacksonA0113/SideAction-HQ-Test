-- Review/staging only. This enables private lookup for a trusted server, never a browser.
begin;

create table sa_private.usbc_login_limits (
  window_minute bigint not null,
  scope text not null check (scope in ('global','address','number')),
  key_hash bytea not null check (octet_length(key_hash)=32),
  hits integer not null check (hits > 0),
  primary key(window_minute,scope,key_hash)
);
alter table sa_private.usbc_login_limits enable row level security;
revoke all on sa_private.usbc_login_limits from public, anon, authenticated, service_role;

create function sa_private.consume_usbc_login_limit(
  p_window bigint, p_scope text, p_hash bytea, p_limit integer
) returns boolean
language plpgsql security invoker set search_path=''
as $$
begin
  insert into sa_private.usbc_login_limits as l(window_minute,scope,key_hash,hits)
    values(p_window,p_scope,p_hash,1)
    on conflict (window_minute,scope,key_hash)
    do update set hits=l.hits+1 where l.hits<p_limit;
  return found;
end;
$$;

create function sa_private.usbc_login_match(p_number text)
returns table(account_id uuid, recovery_email text)
language sql stable security invoker set search_path=''
as $$
  select u.id,u.email::text
    from sa_private.verified_bowlers v
    join public.sa_bowler_profile p on p.user_id=v.user_id and p.usbc_claim=v.usbc_number
    join auth.users u on u.id=v.user_id
    where v.usbc_number=p_number
      and u.email_confirmed_at is not null and nullif(btrim(u.email),'') is not null
      and not u.is_anonymous;
$$;

create function sa_private.resolve_usbc_login(
  p_number text, p_number_hash text, p_address_hash text
) returns jsonb
language plpgsql security definer set search_path=''
as $$
declare v_window bigint := floor(extract(epoch from clock_timestamp())/60);
begin
  if p_number is null or p_number !~ '^[A-Z0-9][A-Z0-9-]{2,31}$'
      or p_number_hash is null or p_number_hash !~ '^[0-9a-f]{64}$'
      or p_address_hash is null or p_address_hash !~ '^[0-9a-f]{64}$' then
    return null;
  end if;
  -- Consume the bounded global bucket first so a flood cannot create unbounded hash rows.
  if not sa_private.consume_usbc_login_limit(v_window,'global',decode(repeat('0',64),'hex'),240) then return null; end if;
  delete from sa_private.usbc_login_limits where window_minute < v_window-2;
  if not sa_private.consume_usbc_login_limit(v_window,'address',decode(p_address_hash,'hex'),24) then return null; end if;
  if not sa_private.consume_usbc_login_limit(v_window,'number',decode(p_number_hash,'hex'),8) then return null; end if;
  return (
    select jsonb_build_object('account_id',m.account_id,'recovery_email',m.recovery_email)
    from sa_private.usbc_login_match(p_number) m
  );
end;
$$;

create function sa_private.usbc_login_still_matches(p_number text,p_account_id uuid,p_recovery_email text)
returns boolean
language sql stable security definer set search_path=''
as $$
  select exists(select 1 from sa_private.usbc_login_match(p_number) m
    where m.account_id=p_account_id and m.recovery_email=p_recovery_email);
$$;

revoke all on function sa_private.consume_usbc_login_limit(bigint,text,bytea,integer),
  sa_private.usbc_login_match(text),sa_private.resolve_usbc_login(text,text,text),
  sa_private.usbc_login_still_matches(text,uuid,text) from public,anon,authenticated,service_role;

-- A verified login identifier cannot be swapped/reinstated via profile editing; clear
-- owner verification before requesting a reviewed number change.
create function sa_private.guard_verified_usbc_change()
returns trigger
language plpgsql security definer set search_path=''
as $$
begin
  if old.usbc_claim is distinct from new.usbc_claim and exists
    (select 1 from sa_private.verified_bowlers v where v.user_id=old.user_id) then
    raise exception 'Ask the owner to clear verification before changing your number' using errcode='42501';
  end if;
  return new;
end;
$$;
revoke all on function sa_private.guard_verified_usbc_change() from public,anon,authenticated,service_role;
create trigger guard_verified_usbc_change before update of usbc_claim on public.sa_bowler_profile
for each row execute function sa_private.guard_verified_usbc_change();

create function public.sa_resolve_usbc_login(p_number text,p_number_hash text,p_address_hash text)
returns jsonb
language sql security invoker set search_path=''
as $$ select sa_private.resolve_usbc_login(p_number,p_number_hash,p_address_hash); $$;

create function public.sa_usbc_login_still_matches(p_number text,p_account_id uuid,p_recovery_email text)
returns boolean
language sql stable security invoker set search_path=''
as $$ select sa_private.usbc_login_still_matches(p_number,p_account_id,p_recovery_email); $$;

revoke all on function public.sa_resolve_usbc_login(text,text,text),
  public.sa_usbc_login_still_matches(text,uuid,text) from public,anon,authenticated,service_role;
grant usage on schema sa_private to service_role;
grant execute on function public.sa_resolve_usbc_login(text,text,text),
  public.sa_usbc_login_still_matches(text,uuid,text),sa_private.resolve_usbc_login(text,text,text),
  sa_private.usbc_login_still_matches(text,uuid,text) to service_role;

commit;
