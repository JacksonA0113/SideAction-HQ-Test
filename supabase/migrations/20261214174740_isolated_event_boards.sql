-- Separate guest boards for separate directors' events. Never modify legacy live_board.
begin;

create table sa_private.event_boards (
  id uuid primary key default gen_random_uuid(),
  director_id uuid not null references auth.users(id) on delete cascade,
  session_ref uuid not null,
  payload jsonb not null,
  updated_at timestamptz not null default clock_timestamp(),
  unique (director_id,session_ref)
);
alter table sa_private.event_boards enable row level security;
revoke all on table sa_private.event_boards from public, anon, authenticated, service_role;

-- Validate the public JSON shape on the server as well as projecting it in the
-- browser. Unknown keys, objects in scalar fields, email addresses, and codes
-- cannot be accidentally persisted by a client that bypasses the projector.
create function sa_private.event_board_shape(value jsonb, spec jsonb) returns boolean
language plpgsql immutable security invoker set search_path=''
as $$
declare
  k text; v jsonb; s text;
begin
  if jsonb_typeof(spec) = 'array' then
    if jsonb_typeof(value) is distinct from 'array' then return false; end if;
    if jsonb_array_length(value) > (spec->>1)::integer then return false; end if;
    for v in select item from jsonb_array_elements(value) as items(item) loop
      if not sa_private.event_board_shape(v,spec->0) then return false; end if;
    end loop;
    return true;
  end if;
  if jsonb_typeof(spec) = 'object' then
    if jsonb_typeof(value) is distinct from 'object' then return false; end if;
    for k,v in select key,item from jsonb_each(value) as fields(key,item) loop
      if not spec ? k or not sa_private.event_board_shape(v,spec->k) then return false; end if;
    end loop;
    return true;
  end if;
  s := value #>> '{}';
  case spec #>> '{}'
    when 'label' then
      return value = 'null'::jsonb or (jsonb_typeof(value) = 'string' and char_length(s) between 1 and 100
        and s !~ '[@[:cntrl:]]' and s !~* '^[[:xdigit:]]{8}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{4}-[[:xdigit:]]{12}$');
    when 'score' then
      return value = 'null'::jsonb or (jsonb_typeof(value) = 'number' and s ~ '^([0-9]{1,2}|[12][0-9]{2}|300)$');
    when 'total' then
      return value = 'null'::jsonb or (jsonb_typeof(value) = 'number' and s ~ '^[0-9]{1,5}$');
    when 'bool' then return jsonb_typeof(value) = 'boolean';
    when 'format' then return s in ('match','sweeper');
    when 'scoring' then return s in ('scratch','handicap');
    when 'standing' then return value = 'null'::jsonb or s in ('Pending','Final','Advances','Eliminated');
    when 'event' then return s in ('Handicap Brackets','Scratch Brackets','Handicap Reverse Brackets','Scratch Reverse Brackets',
      'Blind Draw Doubles','Handicap High Game & Series','Scratch High Game & Series','Scratch Eliminator','Handicap Eliminator');
    else return false;
  end case;
end;
$$;

create function sa_private.publish_event_board(p_session_ref uuid,p_payload jsonb) returns uuid
language plpgsql security definer set search_path=''
as $$
declare
  v_actor uuid := sa_private.current_account();
  v_id uuid;
  v_bracket constant jsonb := '{"brackets":[[[{"a":"label","b":"label","w":"label","split":"bool","sa":"score","sb":"score","ha":"total","hb":"total"},4],3],500]}';
  v_doubles constant jsonb := '{"teams":[{"names":["label",2],"total":"total"},1000]}';
  v_standings constant jsonb := '[[{"name":"label","score":"total","status":"standing"},500],4]';
  v_events constant jsonb := jsonb_build_object(
    'Handicap Brackets',v_bracket,'Scratch Brackets',v_bracket,
    'Handicap Reverse Brackets',v_bracket,'Scratch Reverse Brackets',v_bracket,'Blind Draw Doubles',v_doubles,
    'Handicap High Game & Series',v_standings,'Scratch High Game & Series',v_standings,
    'Scratch Eliminator',v_standings,'Handicap Eliminator',v_standings
  );
  v_shape constant jsonb := jsonb_build_object(
    'title','label','people','[{"name":"label","scores":["score",30],"entries":["event",9]},500]'::jsonb,
    'events',v_events,'tournament',
    '{"name":"label","format":"format","scoring":"scoring","qualifyingGames":"total",
      "standings":[{"place":"total","name":"label","scores":["score",30],"total":"total","scratch":"total"},500],
      "matchRounds":[[{"a":"label","b":"label","winner":"label","bye":"bool","scoreA":"total","scoreB":"total"},250],12]}'::jsonb
  );
begin
  if sa_private.membership_kind(v_actor) not in ('owner','complimentary','trialing','active') then
    raise exception 'Director membership is required' using errcode = '42501';
  end if;
  if p_session_ref is null or p_payload is null or octet_length(p_payload::text) > 1048576
      or not (p_payload ?& array['title','people','events'])
      or jsonb_typeof(p_payload->'title') is distinct from 'string'
      or char_length(p_payload->>'title') not between 1 and 80
      or not sa_private.event_board_shape(p_payload,v_shape)
      or not (p_payload @? '$.people[*].name ? (@.type() == "string")'
           or p_payload @? '$.tournament.standings[*].name ? (@.type() == "string")') then
    raise exception 'Invalid event board data' using errcode = '22023';
  end if;

  -- The public board ID is database-generated and never accepted by the writer.
  -- Even the same session reference used by two directors yields distinct boards.
  insert into sa_private.event_boards(director_id,session_ref,payload)
  values(v_actor,p_session_ref,p_payload)
  on conflict (director_id,session_ref) do update
    set payload = excluded.payload, updated_at = clock_timestamp()
  returning id into v_id;
  return v_id;
end;
$$;
create function sa_private.read_event_board(p_board_id uuid) returns jsonb
language sql stable security definer set search_path=''
as $$
  select payload || jsonb_build_object('updated',updated_at)
  from sa_private.event_boards where id = p_board_id;
$$;

create function public.sa_publish_event_board(p_session_ref uuid,p_payload jsonb) returns uuid
language sql security invoker set search_path=''
as $$ select sa_private.publish_event_board(p_session_ref,p_payload); $$;
create function public.sa_read_event_board(p_board_id uuid) returns jsonb
language sql stable security invoker set search_path=''
as $$ select sa_private.read_event_board(p_board_id); $$;

revoke all on function sa_private.event_board_shape(jsonb,jsonb),
  sa_private.publish_event_board(uuid,jsonb), sa_private.read_event_board(uuid),
  public.sa_publish_event_board(uuid,jsonb), public.sa_read_event_board(uuid)
  from public, anon, authenticated, service_role;
grant usage on schema sa_private to anon;
grant execute on function sa_private.publish_event_board(uuid,jsonb), public.sa_publish_event_board(uuid,jsonb) to authenticated;
grant execute on function sa_private.read_event_board(uuid), public.sa_read_event_board(uuid) to anon, authenticated;

commit;
