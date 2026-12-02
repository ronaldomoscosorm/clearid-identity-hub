-- Lista de evacuação ("presentes agora"): quem está dentro da unidade segundo os
-- acessos liberados mais recentes, pela classificação das leitoras (access_readers).
--
-- Por pessoa, dentro da janela p_window_hours:
--   * última leitura de PERÍMETRO (entrada ou saída da unidade);
--   * última leitura de QUALQUER leitora (inclui porta interna) = último local conhecido.
--
-- Situação:
--   * inside       última leitura de perímetro é entrada e a pessoa teve leitura
--                  nas últimas p_confirm_hours horas;
--   * unconfirmed  precisa de confirmação, pelo motivo em "reason":
--       - stale            entrou e não tem leitura há mais de p_confirm_hours horas
--                          (provável saída sem registro);
--       - seen_after_exit  registrou saída e depois foi lida em porta interna
--                          (provável retorno sem registro);
--       - no_entry         só tem leitura em porta interna ou não classificada
--                          (provável entrada sem registro).
--   Quem tem a saída como última leitura não aparece.
--
-- A lista é tão atual quanto os eventos gravados: quem consulta deve mostrar o
-- horário do último evento disponível.
--
-- Requer 20261119120000_access_presence.sql e 20261127120000_access_reports_company.sql.
begin;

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
    c.name  as company_name,
    wt.name as worker_type,
    s.site_name,
    case when s.kind = 'entry' and s.recent then 'inside' else 'unconfirmed' end as status,
    case
      when s.kind = 'entry' and s.recent then null
      when s.kind = 'entry' then 'stale'
      else s.kind
    end as reason,
    s.entry_at, s.entry_door, s.last_at, s.last_door, s.last_side, s.last_area
  from s
  left join public.identities   idt on idt.identity_id = s.identity_id
  left join public.companies    c   on c.id = idt.company_id
  left join public.worker_types wt  on wt.id = idt.worker_type_id
  -- Leitura interna antiga, sem entrada que a sustente, não entra na lista.
  where s.kind = 'entry' or s.recent
  order by s.site_name, c.name, s.full_name, s.person_key;
$$;

comment on function public.access_presence_now(text, integer, integer) is
  'Lista de evacuação: pessoas dentro da unidade (última leitura de perímetro é entrada) e pessoas a confirmar, com empresa, tipo, entrada e último local conhecido. Considera os acessos liberados das últimas p_window_hours horas.';

grant execute on function public.access_presence_now(text, integer, integer) to authenticated;

commit;
