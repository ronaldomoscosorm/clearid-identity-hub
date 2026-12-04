-- Tipo do trabalhador nos relatórios de eventos, permanência e evacuação, e empresa do
-- ClearID para quem é Colaborador.
--
-- Tipo do trabalhador: o gravado no cadastro (identities.worker_type_id → worker_types.name).
-- Pessoa sem tipo gravado é Colaborador (o tipo padrão do cliente), como no restante do
-- sistema. Evento sem Identity ID (visitante ou credencial sem pessoa) fica sem tipo.
--
-- Empresa:
--   * Colaborador (ou sem tipo): a empresa do ClearID (companyData.companyName), guardada
--     em identities.clearid_company_name; se ainda não foi carregada, a empresa vinculada;
--   * demais tipos: a empresa vinculada no cadastro (identities.company_id → companies.name).
--
-- identities.clearid_company_name é preenchida pela carga
-- (scripts/carregar_empresa_clearid_supabase.py, no repositório da API) e atualizada pelo
-- sistema ao listar ou salvar a pessoa.
--
-- Requer 20261127120000_access_reports_company.sql. Recria access_presence_daily e
-- access_presence_now (substitui o corpo de 20261202140000_access_presence_now.sql).
begin;

-- ---------------------------------------------------------------------
-- 1) Empresa do ClearID no cadastro-sombra
-- ---------------------------------------------------------------------
alter table public.identities
  add column if not exists clearid_company_name text;

comment on column public.identities.clearid_company_name is
  'Empresa gravada no ClearID (companyData.companyName). Usada nos relatórios para quem é Colaborador. Vazio = ClearID sem empresa; null = ainda não carregada.';

-- ---------------------------------------------------------------------
-- 2) Tipo padrão (Colaborador) de cada cliente — mesma regra do front (findColaboradorId)
-- ---------------------------------------------------------------------
create or replace view public.worker_type_defaults
  with (security_invoker = true) as
select distinct on (w.profile)
  w.profile,
  w.id,
  w.name
from public.worker_types w
where lower(btrim(w.name)) like '%colaborador%'
   or w.argus_worker_type_code = 'Colaborador'
   or upper(coalesce(w.code, '')) = 'COL'
order by
  w.profile,
  case
    when lower(btrim(w.name)) = 'colaborador'      then 1
    when lower(btrim(w.name)) like '%colaborador%' then 2
    when w.argus_worker_type_code = 'Colaborador'  then 3
    else 4
  end,
  w.display_index nulls last,
  w.name;

comment on view public.worker_type_defaults is
  'Tipo de trabalhador padrão (Colaborador) de cada cliente: o que vale para a pessoa sem tipo gravado.';

grant select on public.worker_type_defaults to authenticated;

-- ---------------------------------------------------------------------
-- 3) Eventos: empresa conforme o tipo e coluna worker_type (no fim: create or replace
--    só permite acrescentar colunas)
-- ---------------------------------------------------------------------
create or replace view public.access_events_view
  with (security_invoker = true) as
select
  e.id,
  e.profile,
  t.category        as event_category,
  t.name            as event_name,
  t.sdk_name        as event_sdk_name,
  e.door,
  e.side,
  e.first_name,
  e.last_name,
  nullif(trim(concat_ws(' ', e.first_name, e.last_name)), '') as full_name,
  e.credential,
  e.event_timestamp,
  e.time_zone,
  e.credential_code,
  e.external_id,
  e.identity_id,
  e.visitor_identity_id,
  e.area_name,
  e.home_site_name,
  e.home_site_id,
  e.source,
  e.source_file,
  e.imported_by,
  e.created_at,
  public.search_text(concat_ws(' ', e.first_name, e.last_name)) as full_name_search,
  case
    when e.identity_id is not null and (i.worker_type_id is null or i.worker_type_id = d.id)
      then coalesce(nullif(btrim(i.clearid_company_name), ''), c.name)
    else c.name
  end               as company_name,
  case
    when e.identity_id is null then null
    else coalesce(wt.name, d.name, 'Colaborador')
  end               as worker_type
from public.access_events e
join public.access_event_types t on t.id = e.event_type_id
left join public.identities i           on i.identity_id = e.identity_id
left join public.companies  c           on c.id = i.company_id
left join public.worker_types wt        on wt.id = i.worker_type_id
left join public.worker_type_defaults d on d.profile = e.profile;

-- ---------------------------------------------------------------------
-- 4) Permanência por dia: mesma regra de empresa e coluna worker_type
--    (mudar as colunas de retorno exige recriar a função)
-- ---------------------------------------------------------------------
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
  full_name_search    text,
  company_name        text,
  worker_type         text)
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
    public.search_text(d.full_name)                                                      as full_name_search,
    case
      when d.identity_id is not null and (idt.worker_type_id is null or idt.worker_type_id = wd.id)
        then coalesce(nullif(btrim(idt.clearid_company_name), ''), c.name)
      else c.name
    end                                                                                  as company_name,
    case
      when d.identity_id is null then null
      else coalesce(wt.name, wd.name, 'Colaborador')
    end                                                                                  as worker_type
  from d
  left join public.identities idt          on idt.identity_id = d.identity_id
  left join public.companies  c            on c.id = idt.company_id
  left join public.worker_types wt         on wt.id = idt.worker_type_id
  left join public.worker_type_defaults wd on wd.profile = p_profile
  order by d.work_date, d.site_name, d.full_name, d.person_key;
$$;

comment on function public.access_presence_daily(text, date, date, text, text, text, time) is
  'Permanência por pessoa, site e dia: primeiro/último acesso, tempo total (primeiro e último registro), horas efetivas (pares entrada → saída), tipo do trabalhador e empresa (a do ClearID para Colaborador; a vinculada para os demais).';

grant execute on function public.access_presence_daily(text, date, date, text, text, text, time) to authenticated;

-- ---------------------------------------------------------------------
-- 5) Lista de evacuação: mesma regra de empresa e tipo (colunas de retorno inalteradas)
-- ---------------------------------------------------------------------
create or replace function public.access_presence_now(
  p_profile        text,
  p_window_hours   integer default 24,
  p_confirm_hours  integer default 12)
returns table (
  person_key           text,
  identity_id          text,
  visitor_identity_id  text,
  external_id          text,
  full_name            text,
  company_name         text,
  worker_type          text,
  site_name            text,
  status               text,
  reason               text,
  entry_at             timestamptz,
  entry_door           text,
  last_at              timestamptz,
  last_door            text,
  last_side            text,
  last_area            text)
language sql
stable
security invoker
set search_path = public
as $$
  with m as (
    select v.*
    from public.access_movements_view v
    where v.profile = p_profile
      and v.person_key is not null
      and v.event_timestamp >= now() - make_interval(hours => greatest(p_window_hours, 1))
  ),
  last_any as (
    select distinct on (m.person_key) m.*
    from m
    order by m.person_key, m.event_timestamp desc, m.id desc
  ),
  last_perimeter as (
    select distinct on (m.person_key)
      m.person_key, m.id, m.event_timestamp, m.door, m.direction, m.site_name
    from m
    where m.direction in ('entry', 'exit')
    order by m.person_key, m.event_timestamp desc, m.id desc
  ),
  s as (
    select
      a.person_key, a.identity_id, a.visitor_identity_id, a.external_id, a.full_name,
      case when p.direction = 'entry' then coalesce(p.site_name, a.site_name) else a.site_name end as site_name,
      case
        when p.direction = 'entry' then 'entry'
        when p.direction = 'exit'  then 'seen_after_exit'
        else 'no_entry'
      end as kind,
      a.event_timestamp >= now() - make_interval(hours => greatest(p_confirm_hours, 1)) as recent,
      case when p.direction = 'entry' then p.event_timestamp end as entry_at,
      case when p.direction = 'entry' then p.door end            as entry_door,
      a.event_timestamp as last_at,
      a.door            as last_door,
      a.side            as last_side,
      a.area_name       as last_area
    from last_any a
    left join last_perimeter p on p.person_key = a.person_key
    -- Fora: a última leitura da pessoa é a própria saída.
    where p.id is null or p.direction = 'entry' or p.id <> a.id
  )
  select
    s.person_key, s.identity_id, s.visitor_identity_id, s.external_id, s.full_name,
    case
      when s.identity_id is not null and (idt.worker_type_id is null or idt.worker_type_id = wd.id)
        then coalesce(nullif(btrim(idt.clearid_company_name), ''), c.name)
      else c.name
    end as company_name,
    case
      when s.identity_id is null then null
      else coalesce(wt.name, wd.name, 'Colaborador')
    end as worker_type,
    s.site_name,
    case when s.kind = 'entry' and s.recent then 'inside' else 'unconfirmed' end as status,
    case
      when s.kind = 'entry' and s.recent then null
      when s.kind = 'entry' then 'stale'
      else s.kind
    end as reason,
    s.entry_at, s.entry_door, s.last_at, s.last_door, s.last_side, s.last_area
  from s
  left join public.identities   idt        on idt.identity_id = s.identity_id
  left join public.companies    c          on c.id = idt.company_id
  left join public.worker_types wt         on wt.id = idt.worker_type_id
  left join public.worker_type_defaults wd on wd.profile = p_profile
  -- Leitura interna antiga, sem entrada que a sustente, não entra na lista.
  where s.kind = 'entry' or s.recent
  order by s.site_name, 6, s.full_name, s.person_key;
$$;

comment on function public.access_presence_now(text, integer, integer) is
  'Lista de evacuação: pessoas dentro da unidade (última leitura de perímetro é entrada) e pessoas a confirmar, com empresa (a do ClearID para Colaborador), tipo, entrada e último local conhecido. Considera os acessos liberados das últimas p_window_hours horas.';

grant execute on function public.access_presence_now(text, integer, integer) to authenticated;

-- ---------------------------------------------------------------------
-- 6) Empresas que aparecem nos relatórios do cliente (filtro por empresa): as cadastradas
--    e as do ClearID dos colaboradores com eventos
-- ---------------------------------------------------------------------
create or replace function public.access_report_companies(p_profile text)
returns table (name text)
language sql
stable
security invoker
set search_path = public
as $$
  select x.name
  from (
    select c.name
    from public.companies c
    where c.profile = p_profile
    union
    select nullif(btrim(i.clearid_company_name), '')
    from public.identities i
    left join public.worker_type_defaults d on d.profile = p_profile
    where (i.worker_type_id is null or i.worker_type_id = d.id)
      and i.identity_id in (
        select e.identity_id
        from public.access_events e
        where e.profile = p_profile and e.identity_id is not null)
  ) x
  where x.name is not null
  order by x.name;
$$;

comment on function public.access_report_companies(text) is
  'Nomes de empresa que podem aparecer nos relatórios de acesso do cliente: empresas cadastradas e empresas do ClearID dos colaboradores com eventos.';

grant execute on function public.access_report_companies(text) to authenticated;

-- ---------------------------------------------------------------------
-- 7) Pessoas com eventos e a situação da empresa do ClearID (usada pela carga)
-- ---------------------------------------------------------------------
create or replace function public.access_events_people(p_profile text)
returns table (
  identity_id           text,
  registered            boolean,
  clearid_company_name  text)
language sql
stable
security invoker
set search_path = public
as $$
  select x.identity_id, i.identity_id is not null, i.clearid_company_name
  from (
    select distinct e.identity_id
    from public.access_events e
    where e.profile = p_profile and e.identity_id is not null
  ) x
  left join public.identities i on i.identity_id = x.identity_id
  order by x.identity_id;
$$;

comment on function public.access_events_people(text) is
  'Pessoas (Identity ID) com eventos de acesso no cliente: se já têm cadastro-sombra e a empresa do ClearID carregada.';

grant execute on function public.access_events_people(text) to authenticated;

commit;
