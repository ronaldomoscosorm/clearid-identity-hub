-- Resumo da permanência por empresa: nº de colaboradores e horas no período.
--
-- Agrupa public.access_presence_daily (uma linha por pessoa, site e dia) pela empresa
-- vinculada à pessoa no cadastro. Pessoas sem empresa ficam em uma linha com
-- company_name nulo. Os filtros são os mesmos do relatório de permanência e entram como
-- parâmetros porque precisam valer antes do agrupamento.
--
-- Requer 20261127120000_access_reports_company.sql (company_name e full_name_search
-- em access_presence_daily).
begin;

create or replace function public.access_presence_company_summary(
  p_profile        text,
  p_from           date,
  p_to             date,
  p_sites          text[] default null,
  p_companies      text[] default null,
  p_name_like      text default null,
  p_external_like  text default null,
  p_time_zone      text default 'America/Sao_Paulo',
  p_day_start      time default '00:00')
returns table (
  company_name     text,
  people           integer,
  total_hours      numeric,
  effective_hours  numeric)
language sql
stable
security invoker
set search_path = public
as $$
  select
    d.company_name,
    count(distinct d.person_key)::integer                                         as people,
    round((extract(epoch from sum(d.total_duration)) / 3600.0)::numeric, 2)      as total_hours,
    round((extract(epoch from sum(d.effective_duration)) / 3600.0)::numeric, 2)  as effective_hours
  from public.access_presence_daily(
         p_profile, p_from, p_to, null, null, p_time_zone, p_day_start) d
  where (coalesce(cardinality(p_sites), 0) = 0 or d.site_name = any(p_sites))
    and (coalesce(cardinality(p_companies), 0) = 0 or d.company_name = any(p_companies))
    and (p_name_like is null or d.full_name_search ilike p_name_like)
    and (p_external_like is null or d.external_id ilike p_external_like)
  group by d.company_name
  order by d.company_name nulls last;
$$;

comment on function public.access_presence_company_summary(text, date, date, text[], text[], text, text, text, time) is
  'Permanência por empresa no período: pessoas distintas, tempo total (primeiro e último registro de cada dia) e horas efetivas (pares entrada → saída). p_sites/p_companies vazios = todos; p_name_like e p_external_like são padrões ILIKE (o do nome já normalizado por search_text).';

grant execute on function public.access_presence_company_summary(text, date, date, text[], text[], text, text, text, time) to authenticated;

commit;
