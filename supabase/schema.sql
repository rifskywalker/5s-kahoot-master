-- Run once in the Supabase SQL Editor. Safe to rerun; existing game data stays.
create table if not exists public.quiz_rooms (
  code text primary key,
  host_hash text not null,
  topic uuid not null default gen_random_uuid(),
  title text not null,
  questions jsonb not null,
  duration integer not null check (duration between 10 and 60),
  status text not null default 'waiting' check (status in ('waiting','active','reveal','finished')),
  question_index integer not null default -1,
  started_at timestamptz,
  expires_at timestamptz not null default (now() + interval '48 hours'),
  created_at timestamptz not null default now()
);
create table if not exists public.quiz_players (
  id uuid primary key default gen_random_uuid(),
  room_code text not null references public.quiz_rooms(code) on delete cascade,
  token_hash text not null,
  employee text not null,
  name text not null,
  created_at timestamptz not null default now(),
  unique(room_code,employee), unique(room_code,token_hash)
);
create table if not exists public.quiz_answers (
  player_id uuid not null references public.quiz_players(id) on delete cascade,
  question_index integer not null,
  choice integer not null check(choice between 0 and 3),
  score integer not null,
  correct boolean not null,
  elapsed_ms integer not null,
  primary key(player_id,question_index)
);
alter table public.quiz_rooms enable row level security;
alter table public.quiz_players enable row level security;
alter table public.quiz_answers enable row level security;
-- All data goes through the server. No public table policies or client writes.
revoke all on public.quiz_rooms,public.quiz_players,public.quiz_answers from anon,authenticated;
grant all on public.quiz_rooms,public.quiz_players,public.quiz_answers to service_role;

create or replace function public.quiz_snapshot(p_code text,p_hash text)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  r quiz_rooms; p quiz_players; is_host boolean; phase text; q jsonb;
  board jsonb; roster jsonb; own jsonb; counts jsonb; count_players integer;
begin
  select * into r from quiz_rooms where code=p_code and expires_at>clock_timestamp();
  if not found then raise exception 'ROOM_NOT_FOUND'; end if;
  is_host := r.host_hash=p_hash;
  select * into p from quiz_players where room_code=p_code and token_hash=p_hash;
  if not is_host and p.id is null then raise exception 'UNAUTHORIZED'; end if;
  phase:=r.status;
  if phase='active' and clock_timestamp() >= r.started_at+make_interval(secs=>r.duration) then phase:='reveal'; end if;
  q:=r.questions->r.question_index;
  select count(*) into count_players from quiz_players where room_code=p_code;
  with scores as (
    select pl.id,pl.name,pl.employee,pl.created_at,coalesce(sum(a.score),0)::integer score,
      count(*) filter(where a.correct)::integer correct,
      coalesce(sum(a.elapsed_ms),0)::bigint elapsed
    from quiz_players pl left join quiz_answers a on a.player_id=pl.id
    where pl.room_code=p_code group by pl.id
  ), ranked as (
    select *,row_number() over(order by score desc,correct desc,elapsed asc,created_at asc,id) rank from scores
  ) select
    coalesce(jsonb_agg(jsonb_build_object('name',name,'score',score,'correct',correct,'rank',rank) order by rank) filter(where rank<=10),'[]'),
    coalesce(jsonb_agg(jsonb_build_object('employee',employee,'name',name,'score',score,'correct',correct,'rank',rank) order by rank),'[]'),
    max(case when id=p.id then jsonb_build_object('name',name,'score',score,'correct',correct,'rank',rank)::text end)::jsonb
  into board,roster,own from ranked;
  -- During an open question withhold the updated leaderboard and personal total;
  -- otherwise a player could infer whether an answer was correct before reveal.
  select coalesce(jsonb_agg(n order by choice),'[]') into counts from (
    select c.choice,count(a.player_id) n from generate_series(0,3) c(choice)
    left join quiz_answers a on a.question_index=r.question_index and a.choice=c.choice
      and a.player_id in(select id from quiz_players where room_code=p_code)
    group by c.choice
  ) t;
  return jsonb_build_object(
    'code',r.code,'title',r.title,'topic',r.topic,'status',phase,
    'index',r.question_index,'total',jsonb_array_length(r.questions),'duration',r.duration,
    'serverNow',extract(epoch from clock_timestamp())*1000,
    'deadline',extract(epoch from (r.started_at+make_interval(secs=>r.duration)))*1000,
    'playerCount',count_players,'isHost',is_host,
    'question',case when phase in('active','reveal') then jsonb_build_object('question',q->'question','options',q->'options') else null end,
    'correctAnswer',case when phase='reveal' then q->'answer' else null end,
    'leaderboard',case when phase in('reveal','finished') then board else '[]'::jsonb end,
    'players',case when is_host and phase<>'active' then roster else '[]'::jsonb end,
    'me',case when phase='active' then jsonb_build_object('name',p.name) else own end,
    'selected',(select choice from quiz_answers where player_id=p.id and question_index=r.question_index),
    'answerCount',(select count(*) from quiz_answers a join quiz_players pl on pl.id=a.player_id where pl.room_code=p_code and a.question_index=r.question_index),
    'distribution',case when phase='reveal' then counts else null end,
    'myAnswer',case when phase='reveal' then (select jsonb_build_object('correct',correct,'score',score) from quiz_answers where player_id=p.id and question_index=r.question_index) else null end
  );
end $$;

create or replace function public.quiz_engine(p_action text,p_code text,p_hash text,p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  r quiz_rooms; pl quiz_players; q jsonb; t timestamptz; elapsed integer; points integer; good boolean;
begin
  if p_action='create' then
    if jsonb_array_length(p_data->'questions') not between 1 and 40 then raise exception 'INVALID_INPUT'; end if;
    insert into quiz_rooms(code,host_hash,title,questions,duration)
    values(p_code,p_hash,p_data->>'title',p_data->'questions',(p_data->>'duration')::integer);
    return public.quiz_snapshot(p_code,p_hash);
  end if;
  if p_action='state' then return public.quiz_snapshot(p_code,p_hash); end if;
  -- Answers share the room lock, allowing concurrent players. Host transitions
  -- take an exclusive lock, so an answer cannot cross into another question.
  if p_action='answer' then
    select * into r from quiz_rooms where code=p_code and expires_at>clock_timestamp() for share;
  else
    select * into r from quiz_rooms where code=p_code and expires_at>clock_timestamp() for update;
  end if;
  if not found then raise exception 'ROOM_NOT_FOUND'; end if;
  if p_action='join' then
    if r.status<>'waiting' then raise exception 'GAME_ALREADY_STARTED'; end if;
    if (select count(*) from quiz_players where room_code=p_code)>=150 then raise exception 'ROOM_FULL'; end if;
    if length(p_data->>'employee') not between 1 and 30 or length(p_data->>'name') not between 1 and 40 then raise exception 'INVALID_INPUT'; end if;
    if exists(select 1 from quiz_players where room_code=p_code and employee=p_data->>'employee') then raise exception 'EMPLOYEE_EXISTS'; end if;
    insert into quiz_players(room_code,token_hash,employee,name) values(p_code,p_hash,p_data->>'employee',p_data->>'name');
    return public.quiz_snapshot(p_code,p_hash);
  elsif p_action='answer' then
    select * into pl from quiz_players where room_code=p_code and token_hash=p_hash;
    if not found then raise exception 'UNAUTHORIZED'; end if;
    t:=clock_timestamp();
    if r.status<>'active' or (p_data->>'index')::integer<>r.question_index or t>=r.started_at+make_interval(secs=>r.duration) then raise exception 'QUESTION_CLOSED'; end if;
    q:=r.questions->r.question_index;
    elapsed:=greatest(0,floor(extract(epoch from(t-r.started_at))*1000)::integer);
    good:=(p_data->>'choice')::integer=(q->>'answer')::integer;
    points:=case when good then 500+floor(500*(1-least(elapsed::numeric/(r.duration*1000),1)))::integer else 0 end;
    insert into quiz_answers(player_id,question_index,choice,score,correct,elapsed_ms)
    values(pl.id,r.question_index,(p_data->>'choice')::integer,points,good,elapsed)
    on conflict(player_id,question_index) do nothing;
    return jsonb_build_object('accepted',true,'selected',(select choice from quiz_answers where player_id=pl.id and question_index=r.question_index));
  end if;
  if r.host_hash<>p_hash then raise exception 'UNAUTHORIZED'; end if;
  if p_action='start' then
    if r.status<>'waiting' then raise exception 'INVALID_TRANSITION'; end if;
    if not exists(select 1 from quiz_players where room_code=p_code) then raise exception 'NO_PLAYERS'; end if;
    update quiz_rooms set status='active',question_index=0,started_at=clock_timestamp() where code=p_code;
  elsif p_action='reveal' then
    if r.status<>'active' then raise exception 'INVALID_TRANSITION'; end if;
    update quiz_rooms set status='reveal' where code=p_code;
  elsif p_action='next' then
    if r.status<>'reveal' and not(r.status='active' and clock_timestamp()>=r.started_at+make_interval(secs=>r.duration)) then raise exception 'INVALID_TRANSITION'; end if;
    if r.question_index+1>=jsonb_array_length(r.questions) then
      update quiz_rooms set status='finished' where code=p_code;
    else
      update quiz_rooms set status='active',question_index=question_index+1,started_at=clock_timestamp() where code=p_code;
    end if;
  elsif p_action='end' then
    update quiz_rooms set status='finished' where code=p_code;
  else raise exception 'INVALID_ACTION';
  end if;
  -- Only transitions are broadcast. Answer bursts do not fan out to 150 devices.
  perform realtime.send(jsonb_build_object('changed',true),'changed','quiz:'||r.topic::text,false);
  return public.quiz_snapshot(p_code,p_hash);
end $$;

revoke all on function public.quiz_engine(text,text,text,jsonb) from public,anon,authenticated;
revoke all on function public.quiz_snapshot(text,text) from public,anon,authenticated;
grant execute on function public.quiz_engine(text,text,text,jsonb) to service_role;
grant execute on function public.quiz_snapshot(text,text) to service_role;
