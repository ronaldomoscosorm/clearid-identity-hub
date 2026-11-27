-- Relatório de permanência: pesquisa por nome sem diferenciar acentos nem maiúsculas,
-- igual à pesquisa de eventos (20261125120000_access_events_name_search.sql).
-- Requer a função public.search_text criada naquela migração.
--
-- access_presence_daily passa a devolver full_name_search (nome em minúsculas e sem
-- acentos), que o front usa no filtro. Mudar as colunas de retorno exige recriar a
-- função; o corpo é o mesmo de 20261119120000_access_presence.sql, com a coluna nova
-- no fim. Tudo em uma transação, para a função nunca ficar ausente.
begin;

drop function if exists public.access_presence_daily(text, date, date, text, text, text, time);

create function public.access_presence_daily(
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
  unpaired_exits      integer,
  full_name_search    text)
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
    d.entries, d.exits, d.unpaired_entries, d.unpaired_exits,
    public.search_text(d.full_name)                                                      as full_name_search
  from d
  order by d.work_date, d.site_name, d.full_name, d.person_key;
$$;

comment on function public.access_presence_daily(text, date, date, text, text, text, time) is
  'Permanência por pessoa, site e dia: primeiro/último acesso, tempo total (primeiro e último registro) e horas efetivas (pares entrada → saída).';

grant execute on function public.access_presence_daily(text, date, date, text, text, text, time) to authenticated;

commit;
