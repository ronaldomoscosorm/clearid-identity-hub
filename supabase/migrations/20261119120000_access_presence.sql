-- =====================================================================
-- PERMANÊNCIA NO SITE — primeiro/último acesso e horas por colaborador,
-- por site e por dia, a partir de public.access_events.
--
--   * access_readers: catálogo de leitores (porta + lado) do cliente, onde se
--     configura a direção de cada leitora (entrada/saída) e, se preciso, o
--     site da porta. É preenchido por access_readers_sync() com a direção
--     pelo lado (Reader - Entrada / Reader - Saída); depois basta editar a
--     coluna direction das leitoras ligadas ao contrário na controladora
--     (ex.: totem de saída conectado na porta de entrada).
--   * access_readers_sync(): registra no catálogo os leitores que aparecem
--     nos eventos e ainda não estão lá. Não altera o que já foi configurado.
--   * access_readers_view: leitores vistos nos eventos, com a direção pelo
--     lado, a direção configurada e a quantidade de eventos de cada um.
--   * access_movements_view: eventos "Access granted" já com direção, site
--     e chave da pessoa resolvidos.
--   * access_presence_intervals(): cada entrada com a sua saída (pares).
--   * access_presence_daily(): uma linha por pessoa, site e dia, com os dois
--     cálculos: tempo total (primeiro e último registro) e horas efetivas
--     (soma dos pares entrada → saída).
--
-- Regras:
--   * Só entra "Access granted" (acesso negado não é passagem).
--   * Dia = dia local no fuso informado; p_day_start desloca o início do dia
--     para sites com turno que vira a meia-noite (ex.: '05:00').
--   * Primeiro registro do dia é saída  → entrada desconhecida (null).
--   * Último registro do dia é entrada  → saída desconhecida (null).
--   * Entrada ou saída desconhecida     → tempo total não é calculado.
--   * Horas efetivas somam só os pares completos; sem par, ficam nulas.
--
-- Somente objetos novos: não altera access_events nem o que já existe.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Catálogo de leitores
-- ---------------------------------------------------------------------
create table if not exists public.access_readers (
  id          uuid primary key default gen_random_uuid(),
  profile     text not null,                 -- cliente (perfil ClearID)
  door        text not null,                 -- Door, como em access_events.door
  side        text not null default '',      -- Side, como em access_events.side ('' quando o evento não traz lado)
  direction   text check (direction in ('entry', 'exit', 'ignore')),  -- direção da leitora; null = pelo lado
  site_name   text,                          -- site da porta; null = automático (home site da pessoa)
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (profile, door, side)
);

comment on table public.access_readers is
  'Leitores (porta + lado) dos eventos de acesso: direção configurada de cada leitora (entry/exit/ignore) e site da porta.';
comment on column public.access_readers.direction is
  'Direção da leitora: entry = entrada, exit = saída, ignore = fora do cálculo de permanência; null = pelo lado (Reader - Entrada/Saída). Editável.';
comment on column public.access_readers.site_name is
  'Site onde a porta fica. Null = usa o home site da pessoa (home_site_name do evento).';

drop trigger if exists access_readers_set_updated_at on public.access_readers;
create trigger access_readers_set_updated_at
  before update on public.access_readers
  for each row execute function public.set_updated_at();

alter table public.access_readers enable row level security;
drop policy if exists "access_readers_select_all" on public.access_readers;
create policy "access_readers_select_all" on public.access_readers
  for select to authenticated using (true);
drop policy if exists "access_readers_write_all" on public.access_readers;
create policy "access_readers_write_all" on public.access_readers
  for all to authenticated using (true) with check (true);

-- ---------------------------------------------------------------------
-- 2) Direção pelo texto
-- ---------------------------------------------------------------------
-- Pelo lado do leitor: "Reader - Entrada"/"Reader - In" → entry;
-- "Reader - Saída"/"Reader - Out" → exit; outros → null (não classificado).
create or replace function public.access_reader_side_direction(p_side text)
returns text
language sql
immutable
as $$
  select case
    when p_side ~* '(entrada|\min)\s*$'       then 'entry'
    when p_side ~* '(sa[ií]da|\mout)\s*$'     then 'exit'
  end;
$$;

-- ---------------------------------------------------------------------
-- 3) Leitores vistos nos eventos
-- ---------------------------------------------------------------------
-- Registra no catálogo os leitores dos eventos que ainda não estão nele, com a
-- direção pelo lado. Linhas já existentes (configuradas) não são tocadas.
-- Rodar de novo quando surgirem portas novas; até lá elas valem pelo lado.
create or replace function public.access_readers_sync(p_profile text default null)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare n integer;
begin
  insert into public.access_readers (profile, door, side, direction)
  select distinct e.profile, e.door, coalesce(e.side, ''),
         public.access_reader_side_direction(e.side)
  from public.access_events e
  where p_profile is null or e.profile = p_profile
  on conflict (profile, door, side) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

comment on function public.access_readers_sync(text) is
  'Registra em access_readers os leitores (porta + lado) presentes nos eventos e ainda não catalogados. Retorna quantos entraram.';

drop view if exists public.access_readers_view;
create view public.access_readers_view
  with (security_invoker = true) as
select
  s.profile,
  s.door,
  s.side,
  s.events,
  s.first_event_at,
  s.last_event_at,
  public.access_reader_side_direction(s.side)  as direction_by_side,
  coalesce(r.direction, public.access_reader_side_direction(s.side)) as direction,
  (r.id is not null)                           as in_catalog,
  r.site_name,
  r.notes
from (
  select e.profile, e.door, coalesce(e.side, '') as side,
         count(*)               as events,
         min(e.event_timestamp) as first_event_at,
         max(e.event_timestamp) as last_event_at
  from public.access_events e
  group by e.profile, e.door, coalesce(e.side, '')
) s
left join public.access_readers r
  on r.profile = s.profile and r.door = s.door and r.side = s.side;

comment on view public.access_readers_view is
  'Leitores (porta + lado) presentes nos eventos: direção pelo lado, direção em vigor (catálogo) e quantidade de eventos.';

-- ---------------------------------------------------------------------
-- 4) Movimentos: acessos liberados com direção, site e pessoa resolvidos
-- ---------------------------------------------------------------------
create or replace view public.access_movements_view
  with (security_invoker = true) as
select
  e.id,
  e.profile,
  e.event_timestamp,
  e.door,
  e.side,
  coalesce(r.direction, public.access_reader_side_direction(e.side)) as direction,
  coalesce(r.site_name, e.home_site_name)                            as site_name,
  coalesce(e.identity_id, e.visitor_identity_id, nullif(e.external_id, ''), e.credential) as person_key,
  e.identity_id,
  e.visitor_identity_id,
  e.external_id,
  nullif(trim(concat_ws(' ', e.first_name, e.last_name)), '')        as full_name,
  e.home_site_name,
  e.area_name
from public.access_events e
join public.access_event_types t
  on t.id = e.event_type_id and t.sdk_name = 'AccessGranted'
left join public.access_readers r
  on r.profile = e.profile and r.door = e.door and r.side = coalesce(e.side, '');

comment on view public.access_movements_view is
  'Acessos liberados com direção (entry/exit/ignore/null), site e chave da pessoa resolvidos pelo catálogo access_readers.';

-- ---------------------------------------------------------------------
-- 5) Pares entrada → saída
-- ---------------------------------------------------------------------
-- Uma linha por entrada (com a saída seguinte, quando o próximo registro da
-- pessoa naquele site e dia é uma saída) e uma linha por saída sem entrada.
--   entry_at null → entrada desconhecida;  exit_at null → saída desconhecida.
create or replace function public.access_presence_intervals(
  p_profile    text,
  p_from       date,
  p_to         date,
  p_site       text default null,
  p_person     text default null,
  p_time_zone  text default 'America/Sao_Paulo',
  p_day_start  time default '00:00')
returns table (
  work_date    date,
  site_name    text,
  person_key   text,
  identity_id  text,
  external_id  text,
  full_name    text,
  entry_at     timestamptz,
  entry_door   text,
  exit_at      timestamptz,
  exit_door    text,
  duration     interval,
  hours        numeric)
language sql
stable
security invoker
set search_path = public
as $$
  with m as (
    select
      v.id, v.event_timestamp, v.door, v.direction, v.site_name, v.person_key,
      v.identity_id, v.external_id, v.full_name,
      ((v.event_timestamp at time zone p_time_zone) - p_day_start)::date as work_date
    from public.access_movements_view v
    where v.profile = p_profile
      and v.direction in ('entry', 'exit')
      and v.person_key is not null
      and v.event_timestamp >= ((p_from + p_day_start) at time zone p_time_zone)
      and v.event_timestamp <  ((p_to + 1 + p_day_start) at time zone p_time_zone)
      and (p_site is null or v.site_name = p_site)
      and (p_person is null or v.person_key = p_person)
  ),
  seq as (
    select
      m.*,
      lag(m.direction)        over w as prev_direction,
      lead(m.direction)       over w as next_direction,
      lead(m.event_timestamp) over w as next_at,
      lead(m.door)            over w as next_door
    from m
    window w as (partition by m.site_name, m.person_key, m.work_date
                 order by m.event_timestamp, m.id)
  ),
  pairs as (
    select
      s.work_date, s.site_name, s.person_key, s.identity_id, s.external_id, s.full_name,
      case when s.direction = 'entry' then s.event_timestamp end as entry_at,
      case when s.direction = 'entry' then s.door end            as entry_door,
      case when s.direction = 'exit' then s.event_timestamp
           when s.next_direction = 'exit' then s.next_at end     as exit_at,
      case when s.direction = 'exit' then s.door
           when s.next_direction = 'exit' then s.next_door end   as exit_door
    from seq s
    where s.direction = 'entry'
       or (s.direction = 'exit' and s.prev_direction is distinct from 'entry')
  )
  select
    p.work_date, p.site_name, p.person_key, p.identity_id, p.external_id, p.full_name,
    p.entry_at, p.entry_door, p.exit_at, p.exit_door,
    p.exit_at - p.entry_at                                              as duration,
    round((extract(epoch from (p.exit_at - p.entry_at)) / 3600.0)::numeric, 2) as hours
  from pairs p
  order by p.work_date, p.site_name, p.full_name, p.person_key, coalesce(p.entry_at, p.exit_at);
$$;

comment on function public.access_presence_intervals(text, date, date, text, text, text, time) is
  'Pares entrada → saída por pessoa, site e dia. entry_at/exit_at nulos = entrada/saída desconhecida (sem cálculo de horas).';

-- ---------------------------------------------------------------------
-- 6) Resumo diário: primeiro e último acesso + os dois cálculos de horas
-- ---------------------------------------------------------------------
--   first_entry_at  primeiro registro do dia, quando é entrada (senão null = desconhecida)
--   last_exit_at    último registro do dia, quando é saída (senão null = desconhecida)
--   total_*         forma 1: último − primeiro registro (só com entrada e saída conhecidas)
--   effective_*     forma 2: soma dos pares entrada → saída completos
create or replace function public.access_presence_daily(
  p_profile    text,
  p_from       date,
  p_to         date,
  p_site       text default null,
  p_person     text default null,
  p_time_zone  text default 'America/Sao_Paulo',
  p_day_start  time default '00:00')
returns table (
  work_date           date,
  site_name           text,
  person_key          text,
  identity_id         text,
  external_id         text,
  full_name           text,
  first_entry_at      timestamptz,
  last_exit_at        timestamptz,
  total_duration      interval,
  total_hours         numeric,
  effective_duration  interval,
  effective_hours     numeric,
  entries             integer,
  exits               integer,
  unpaired_entries    integer,
  unpaired_exits      integer)
language sql
stable
security invoker
set search_path = public
as $$
  with d as (
    select
      i.work_date, i.site_name, i.person_key,
      max(i.identity_id) as identity_id,
      max(i.external_id) as external_id,
      max(i.full_name)   as full_name,
      (array_agg(i.entry_at order by coalesce(i.entry_at, i.exit_at)))[1]      as first_entry_at,
      (array_agg(i.exit_at  order by coalesce(i.entry_at, i.exit_at) desc))[1] as last_exit_at,
      sum(i.duration)                                                     as effective_duration,
      count(i.entry_at)::integer                                          as entries,
      count(i.exit_at)::integer                                           as exits,
      (count(*) filter (where i.entry_at is not null and i.exit_at is null))::integer as unpaired_entries,
      (count(*) filter (where i.entry_at is null))::integer               as unpaired_exits
    from public.access_presence_intervals(
           p_profile, p_from, p_to, p_site, p_person, p_time_zone, p_day_start) i
    group by i.work_date, i.site_name, i.person_key
  )
  select
    d.work_date, d.site_name, d.person_key, d.identity_id, d.external_id, d.full_name,
    d.first_entry_at,
    d.last_exit_at,
    d.last_exit_at - d.first_entry_at                                                    as total_duration,
    round((extract(epoch from (d.last_exit_at - d.first_entry_at)) / 3600.0)::numeric, 2) as total_hours,
    d.effective_duration,
    round((extract(epoch from d.effective_duration) / 3600.0)::numeric, 2)               as effective_hours,
    d.entries, d.exits, d.unpaired_entries, d.unpaired_exits
  from d
  order by d.work_date, d.site_name, d.full_name, d.person_key;
$$;

comment on function public.access_presence_daily(text, date, date, text, text, text, time) is
  'Permanência por pessoa, site e dia: primeiro/último acesso, tempo total (primeiro e último registro) e horas efetivas (pares entrada → saída).';

grant select, insert, update, delete on public.access_readers to authenticated, service_role;
grant select on public.access_readers_view, public.access_movements_view to authenticated, service_role;
grant execute on function public.access_reader_side_direction(text) to authenticated;
grant execute on function public.access_readers_sync(text) to authenticated;
grant execute on function public.access_presence_intervals(text, date, date, text, text, text, time) to authenticated;
grant execute on function public.access_presence_daily(text, date, date, text, text, text, time) to authenticated;

-- Carga inicial do catálogo com os leitores já presentes nos eventos.
do $$ begin perform public.access_readers_sync(); end $$;
