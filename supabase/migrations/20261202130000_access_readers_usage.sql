-- Uso de cada leitora (porta + lado) nos acessos liberados dos últimos dias, para a tela
-- "Leitoras" sugerir a classificação de cada uma:
--   * na maioria dos dias em que a pessoa usou a leitora, ela foi a PRIMEIRA
--     leitura do dia                                   → entrada da unidade;
--   * na maioria desses dias foi a ÚLTIMA leitura      → saída da unidade;
--   * quase nunca é a primeira nem a última            → porta interna.
-- A base é pessoa-dia (e não leitura) para a conta não se diluir onde a mesma
-- pessoa cruza a portaria várias vezes por dia.
-- A função só mede; a regra da sugestão fica na tela e a decisão é de quem classifica.
--
-- Requer 20261119120000_access_presence.sql (access_readers e a regra de person_key).
begin;

create or replace function public.access_readers_usage(
  p_profile    text,
  p_days       integer default 30,
  p_time_zone  text default 'America/Sao_Paulo')
returns table (
  door          text,
  side          text,
  events        bigint,
  people        bigint,
  person_days   bigint,
  first_of_day  bigint,
  last_of_day   bigint)
language sql
stable
security invoker
set search_path = public
as $$
  with m as (
    select
      e.id, e.door, coalesce(e.side, '') as side, e.event_timestamp,
      coalesce(e.identity_id, e.visitor_identity_id, nullif(e.external_id, ''), e.credential) as person_key,
      (e.event_timestamp at time zone p_time_zone)::date as day
    from public.access_events e
    join public.access_event_types t
      on t.id = e.event_type_id and t.sdk_name = 'AccessGranted'
    where e.profile = p_profile
      and e.event_timestamp >= now() - make_interval(days => greatest(p_days, 1))
  ),
  seq as (
    select
      m.door, m.side, m.person_key, m.day,
      row_number() over (partition by m.person_key, m.day
                         order by m.event_timestamp, m.id)            as from_start,
      row_number() over (partition by m.person_key, m.day
                         order by m.event_timestamp desc, m.id desc)  as from_end
    from m
    where m.person_key is not null
  )
  select
    s.door, s.side,
    count(*)                               as events,
    count(distinct s.person_key)           as people,
    count(distinct (s.person_key, s.day))  as person_days,
    count(*) filter (where s.from_start = 1) as first_of_day,
    count(*) filter (where s.from_end = 1)   as last_of_day
  from seq s
  group by s.door, s.side
  order by s.door, s.side;
$$;

comment on function public.access_readers_usage(text, integer, text) is
  'Por leitora (porta + lado), nos acessos liberados dos últimos p_days dias: leituras, pessoas distintas, pessoas-dia e em quantos desses dias a leitora foi a primeira/última leitura do dia da pessoa. Base da sugestão de classificação (entrada, saída ou interna).';

grant execute on function public.access_readers_usage(text, integer, text) to authenticated;

commit;
