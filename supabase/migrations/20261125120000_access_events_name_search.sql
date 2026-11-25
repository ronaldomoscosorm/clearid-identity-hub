-- Pesquisa de eventos por nome sem diferenciar acentos nem maiúsculas.
-- Ex.: "Letícia Dias de Oliveira" encontra "Leticia Días De Oliveira".
--
-- O ILIKE do PostgreSQL ignora maiúsculas, mas não acentos; e os nomes chegam do
-- Security Center com a acentuação que foi digitada lá. A view passa a expor o
-- nome já normalizado (full_name_search), e o front normaliza o termo do mesmo jeito.

-- Minúsculas e sem acentos. translate() cobre também as maiúsculas acentuadas,
-- porque lower() não as converte quando o banco usa collation "C".
create or replace function public.search_text(value text)
returns text
language sql
immutable
parallel safe
as $$
  select lower(translate(
    coalesce(value, ''),
    'áàâãäåéèêëíìîïóòôõöúùûüçñýÿÁÀÂÃÄÅÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑÝ',
    'aaaaaaeeeeiiiiooooouuuucnyyAAAAAAEEEEIIIIOOOOOUUUUCNY'
  ));
$$;

grant execute on function public.search_text(text) to anon, authenticated, service_role;

-- Mesma view, com a coluna nova no fim (create or replace só permite acrescentar).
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
  public.search_text(concat_ws(' ', e.first_name, e.last_name)) as full_name_search
from public.access_events e
join public.access_event_types t on t.id = e.event_type_id;
