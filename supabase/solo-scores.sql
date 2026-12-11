-- V21 self-paced scores. Run in Supabase SQL Editor once; safe to rerun.
-- Existing room games and their scores are not changed.
create table if not exists public.solo_attempts (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  employee text not null check(employee ~ '^[A-Z0-9_-]{1,30}$'),
  version text not null,
  questions jsonb not null,
  started_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  score integer,
  correct integer check(correct between 0 and 40),
  elapsed_ms bigint,
  answers jsonb,
  check ((completed_at is null and score is null) or (completed_at is not null and score is not null))
);
create index if not exists solo_attempts_board on public.solo_attempts(version,employee,score desc,elapsed_ms,completed_at) where completed_at is not null;
alter table public.solo_attempts enable row level security;
revoke all on public.solo_attempts from anon,authenticated;
grant all on public.solo_attempts to service_role;

create or replace function public.solo_board(p_version text,p_employee text default '')
returns jsonb language sql stable security invoker set search_path=public as $$
  with best as (
    select distinct on(employee) employee,score,correct,elapsed_ms,completed_at,id
    from solo_attempts where version=p_version and completed_at is not null
    order by employee,score desc,elapsed_ms asc,completed_at asc,id
  ), ranked as (
    select *,row_number() over(order by score desc,elapsed_ms asc,completed_at asc,id) rank from best
  )
  select jsonb_build_object(
    'players',count(*),
    'entries',coalesce(jsonb_agg(jsonb_build_object('rank',rank,'employee',employee,'score',score,'correct',correct,'elapsedMs',elapsed_ms) order by rank) filter(where rank<=50),'[]'::jsonb),
    'me',max(case when employee=p_employee then jsonb_build_object('rank',rank,'employee',employee,'score',score,'correct',correct,'elapsedMs',elapsed_ms)::text end)::jsonb
  ) from ranked;
$$;

create or replace function public.solo_engine(p_action text,p_hash text default '',p_data jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path=public as $$
declare
  a solo_attempts; item jsonb; q jsonb; seen integer[]:='{}'; question_id integer;
  choice integer; remaining integer; streak integer:=0; multiplier integer; delta integer;
  score_total integer:=0; correct_total integer:=0; answer_time bigint:=0; elapsed bigint; at_time timestamptz;
begin
  if p_action='leaderboard' then return public.solo_board(p_data->>'version',coalesce(p_data->>'employee','')); end if;
  if p_action='health' then
    perform 1 from solo_attempts limit 1;
    return jsonb_build_object('ready',true);
  end if;
  if p_action='start' then
    if coalesce(p_data->>'employee','') !~ '^[A-Z0-9_-]{1,30}$' or coalesce(length(p_hash),0)<>64
      or coalesce(jsonb_array_length(p_data->'questions'),0)<>40 or coalesce(length(p_data->>'version'),0)=0 then raise exception 'INVALID_INPUT'; end if;
    insert into solo_attempts(token_hash,employee,version,questions)
    values(p_hash,p_data->>'employee',p_data->>'version',p_data->'questions')
    on conflict(token_hash) do nothing;
    select * into a from solo_attempts where token_hash=p_hash;
    if a.employee<>p_data->>'employee' or a.version<>p_data->>'version' then raise exception 'UNAUTHORIZED'; end if;
    return jsonb_build_object('attemptId',a.id,'employee',a.employee,'completed',a.completed_at is not null);
  end if;
  select * into a from solo_attempts where token_hash=p_hash for update;
  if not found then raise exception 'ATTEMPT_NOT_FOUND'; end if;
  if p_action<>'finish' then raise exception 'INVALID_ACTION'; end if;
  if a.completed_at is not null then
    return jsonb_build_object('saved',true,'attemptId',a.id,'employee',a.employee,'score',a.score,'correct',a.correct,'elapsedMs',a.elapsed_ms);
  end if;
  if a.started_at<clock_timestamp()-interval '48 hours' then raise exception 'ATTEMPT_EXPIRED'; end if;
  if coalesce(jsonb_array_length(p_data->'answers'),0)<>40 then raise exception 'INCOMPLETE_GAME'; end if;
  for item in select value from jsonb_array_elements(p_data->'answers') loop
    question_id:=(item->>'id')::integer;
    remaining:=(item->>'remainingMs')::integer;
    choice:=(item->>'choice')::integer;
    if question_id is null or question_id=any(seen) or remaining is null or remaining not between 0 and 15000
      or (choice is not null and choice not between 0 and 3) then raise exception 'INVALID_INPUT'; end if;
    seen:=array_append(seen,question_id);
    select value into q from jsonb_array_elements(a.questions) where (value->>'id')::integer=question_id;
    if not found then raise exception 'INVALID_INPUT'; end if;
    if choice is null and remaining<>0 then raise exception 'INVALID_INPUT'; end if;
    answer_time:=answer_time+15000-remaining;
    if choice is not null and remaining>0 and choice=(q->>'answer')::integer then
      streak:=streak+1;correct_total:=correct_total+1;
      multiplier:=case when streak>=35 then 3 when streak>=25 then 2 else 1 end;
      delta:=100*multiplier+floor(remaining::numeric/10)::integer;
    else streak:=0;delta:=-100;
    end if;
    score_total:=score_total+delta;
  end loop;
  at_time:=clock_timestamp();
  elapsed:=greatest(0,floor(extract(epoch from(at_time-a.started_at))*1000)::bigint);
  -- A completion cannot claim more answer time than the whole elapsed session.
  if answer_time>elapsed+3000 then raise exception 'INVALID_TIMING'; end if;
  update solo_attempts set completed_at=at_time,score=score_total,correct=correct_total,elapsed_ms=elapsed,answers=p_data->'answers' where id=a.id;
  return jsonb_build_object('saved',true,'attemptId',a.id,'employee',a.employee,'score',score_total,'correct',correct_total,'elapsedMs',elapsed);
end $$;

revoke all on function public.solo_board(text,text) from public,anon,authenticated;
revoke all on function public.solo_engine(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.solo_board(text,text) to service_role;
grant execute on function public.solo_engine(text,text,jsonb) to service_role;
