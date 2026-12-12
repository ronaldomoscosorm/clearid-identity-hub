-- Site do acesso pela ÁREA do evento, e não pelo site do cadastro da pessoa.
--
-- Até aqui os relatórios (eventos, permanência e evacuação) usavam o "Home Site" da
-- pessoa como site do acesso. Quem é de um site e entra em outro (ex.: cartão provisório
-- emitido em outra unidade) aparecia no site errado.
--
-- Regra nova, na ordem:
--   1. site configurado na leitora (access_readers.site_name), quando houver;
--   2. site da área do evento no ClearID (access_area_sites);
--   3. site do cadastro da pessoa (home_site_name), como antes.
--
--   * access_area_sites: site de cada valor de "Areas" que aparece nos eventos do cliente
--     (o valor inteiro, como gravado; um evento pode trazer mais de uma área: "A, B").
--   * access_area_sites_sync(): recebe do front a relação área → site lida no ClearID e
--     regrava a tabela para as áreas presentes nos eventos. Área que o ClearID não conhece
--     fica fora da tabela e segue pelas regras 1 e 3.
--   * access_movements_view.site_name passa a seguir a regra (vale para permanência e
--     evacuação, sem mudar as funções).
--   * access_events_view ganha a coluna site_name (no fim) com a mesma regra;
--     home_site_name continua disponível.
--
-- Requer 20261203120000_reports_worker_type_company.sql.
begin;

-- ---------------------------------------------------------------------
-- 1) Site de cada área dos eventos
-- ---------------------------------------------------------------------
create table if not exists public.access_area_sites (
  profile     text not null,                 -- cliente (perfil ClearID)
  area_name   text not null,                 -- "Areas" do evento, como em access_events.area_name
  site_name   text not null,                 -- site do ClearID onde a área fica
  updated_at  timestamptz not null default now(),
  primary key (profile, area_name)
);

comment on table public.access_area_sites is
  'Site (ClearID) de cada valor de área dos eventos de acesso. Mantida por access_area_sites_sync().';

alter table public.access_area_sites enable row level security;
drop policy if exists "access_area_sites_select_all" on public.access_area_sites;
create policy "access_area_sites_select_all" on public.access_area_sites
  for select to authenticated using (true);
drop policy if exists "access_area_sites_write_all" on public.access_area_sites;
create policy "access_area_sites_write_all" on public.access_area_sites
  for all to authenticated using (true) with check (true);

grant select, insert, update, delete on public.access_area_sites to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 2) Sincronização com a relação área → site do ClearID
-- ---------------------------------------------------------------------
-- p_areas: objeto JSON { "<nome da área no ClearID>": "<nome do site>" }.
-- Para cada valor de área dos eventos do cliente: vale o valor inteiro se for uma área do
-- ClearID; senão, a primeira das áreas separadas por vírgula que o ClearID conheça.
-- Objeto vazio não altera nada (ClearID sem resposta não apaga o que já está gravado).
-- Retorna quantas linhas foram gravadas ou removidas.
create or replace function public.access_area_sites_sync(p_profile text, p_areas jsonb)
returns integer
language sql
volatile
security invoker
set search_path = public
as $$
  with map as (
    select lower(btrim(j.key)) as area_key, max(btrim(j.value)) as site_name
    from jsonb_each_text(coalesce(p_areas, '{}'::jsonb)) j
    where btrim(j.key) <> '' and btrim(coalesce(j.value, '')) <> ''
    group by 1
  ),
  seen as (
    select distinct e.area_name
    from public.access_events e
    where e.profile = p_profile and e.area_name is not null
  ),
  resolved as (
    select
      s.area_name,
      coalesce(
        (select m.site_name from map m where m.area_key = lower(btrim(s.area_name))),
        (select m.site_name
           from unnest(string_to_array(s.area_name, ',')) with ordinality as t(token, n)
           join map m on m.area_key = lower(btrim(t.token))
          order by t.n
          limit 1)) as site_name
    from seen s
  ),
  removed as (
    delete from public.access_area_sites a
    where a.profile = p_profile
      and exists (select 1 from map)
      and not exists (
        select 1 from resolved r
        where r.area_name = a.area_name and r.site_name is not null)
    returning 1
  ),
  saved as (
    insert into public.access_area_sites (profile, area_name, site_name)
    select p_profile, r.area_name, r.site_name
    from resolved r
    where r.site_name is not null
    on conflict (profile, area_name) do update
      set site_name = excluded.site_name, updated_at = now()
      where public.access_area_sites.site_name is distinct from excluded.site_name
    returning 1
  )
  select ((select count(*) from saved) + (select count(*) from removed))::integer;
$$;

comment on function public.access_area_sites_sync(text, jsonb) is
  'Regrava access_area_sites a partir da relação área → site do ClearID (p_areas), para as áreas presentes nos eventos do cliente.';

grant execute on function public.access_area_sites_sync(text, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------
-- 3) Movimentos: site pela leitora, depois pela área, depois pelo cadastro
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
  coalesce(r.site_name, a.site_name, e.home_site_name)               as site_name,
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
  on r.profile = e.profile and r.door = e.door and r.side = coalesce(e.side, '')
left join public.access_area_sites a
  on a.profile = e.profile and a.area_name = e.area_name;

comment on view public.access_movements_view is
  'Acessos liberados com direção (entry/exit/ignore/null), site (leitora, área do evento ou cadastro, nesta ordem) e chave da pessoa.';

-- ---------------------------------------------------------------------
-- 4) Eventos: coluna site_name com a mesma regra (no fim: create or replace só
--    permite acrescentar colunas)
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
  end               as worker_type,
  coalesce(r.site_name, a.site_name, e.home_site_name) as site_name
from public.access_events e
join public.access_event_types t on t.id = e.event_type_id
left join public.identities i           on i.identity_id = e.identity_id
left join public.companies  c           on c.id = i.company_id
left join public.worker_types wt        on wt.id = i.worker_type_id
left join public.worker_type_defaults d on d.profile = e.profile
left join public.access_readers r
  on r.profile = e.profile and r.door = e.door and r.side = coalesce(e.side, '')
left join public.access_area_sites a
  on a.profile = e.profile and a.area_name = e.area_name;

comment on column public.access_events_view.site_name is
  'Site do acesso: o da leitora, o da área do evento ou, na falta, o do cadastro (home_site_name).';

commit;
