-- Portas liberadas para o acesso manual.
--
-- Cada leitora (porta + lado) passa a informar se aceita acesso manual, na tela
-- "Leitoras". A tela "Acesso manual" só lista as liberadas e o banco recusa o registro
-- nas demais.
--
-- Nenhuma leitora vem liberada: depois de rodar, é preciso marcar as portas em Leitoras.
-- Rodar antes de publicar o front, que já lê a coluna nova.
--
-- Requer 20261218120000_access_manual.sql. Não altera registros existentes.
begin;

alter table public.access_readers
  add column if not exists manual_access boolean not null default false;

comment on column public.access_readers.manual_access is
  'true = a leitora aceita acesso manual (tela Acesso manual).';

-- ---------------------------------------------------------------------
-- 1) Leitoras: a view informa se a leitora aceita acesso manual
-- ---------------------------------------------------------------------
create or replace view public.access_readers_view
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
  r.notes,
  coalesce(r.manual_access, false)             as manual_access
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

-- ---------------------------------------------------------------------
-- 2) Registro: só em leitora liberada
-- ---------------------------------------------------------------------
create or replace function public.access_manual_register(
  p_profile        text,
  p_door           text,
  p_side           text,
  p_identity_id    text,
  p_first_name     text,
  p_last_name      text,
  p_external_id    text,
  p_site_name      text,
  p_site_id        text,
  p_registered_by  text,
  p_time_zone      text default 'America/Sao_Paulo')
returns table (event_id bigint, registered_at timestamptz)
language plpgsql
security invoker
set search_path = public
as $$
declare
  c_credential constant text := 'Acesso manual';
  v_side       text := nullif(btrim(coalesce(p_side, '')), '');
  v_type       uuid;
  v_ts         timestamptz := date_trunc('second', now());
  v_id         bigint;
  v_same       text;
begin
  if nullif(btrim(coalesce(p_profile, '')), '') is null
     or nullif(btrim(coalesce(p_door, '')), '') is null
     or nullif(btrim(coalesce(p_identity_id, '')), '') is null
     or nullif(btrim(concat_ws(' ', p_first_name, p_last_name)), '') is null
     or nullif(btrim(coalesce(p_site_name, '')), '') is null
     or nullif(btrim(coalesce(p_registered_by, '')), '') is null then
    raise exception 'Cliente, site, porta, pessoa e usuário são obrigatórios.'
      using errcode = 'P0001', detail = 'missing_fields';
  end if;

  if not exists (select 1 from public.access_readers r
                  where r.profile = p_profile and r.door = p_door and r.side = coalesce(v_side, '')
                    and r.manual_access) then
    raise exception 'Esta porta não aceita acesso manual. A liberação é feita na tela Leitoras.'
      using errcode = 'P0001', detail = 'door_not_allowed';
  end if;

  if not exists (select 1
                   from public.identities i
                   join public.access_manual_worker_types w
                     on w.id = i.worker_type_id and w.profile = p_profile
                  where i.identity_id = p_identity_id and not i.is_deleted) then
    raise exception 'O acesso manual é permitido apenas para Entregador-Motorista.'
      using errcode = 'P0001', detail = 'not_allowed_type';
  end if;

  select t.id into v_type from public.access_event_types t where t.sdk_name = 'AccessGranted';
  if v_type is null then
    raise exception 'Tipo de evento "Access granted" não cadastrado.'
      using errcode = 'P0001', detail = 'missing_event_type';
  end if;

  -- A chave do evento é (tipo, porta, lado, segundo, credencial). Dois motoristas na mesma
  -- porta e no mesmo segundo colidem: o segundo registro avança um segundo. A mesma pessoa
  -- no mesmo segundo é clique repetido e devolve o registro que já existe.
  for attempt in 1..5 loop
    begin
      insert into public.access_events (
        profile, event_type_id, door, side, first_name, last_name, credential,
        event_timestamp, time_zone, external_id, identity_id,
        home_site_name, home_site_id, source, imported_by)
      values (
        p_profile, v_type, p_door, v_side,
        nullif(btrim(coalesce(p_first_name, '')), ''), nullif(btrim(coalesce(p_last_name, '')), ''),
        c_credential, v_ts, p_time_zone,
        nullif(btrim(coalesce(p_external_id, '')), ''), p_identity_id,
        btrim(p_site_name), nullif(btrim(coalesce(p_site_id, '')), ''), 'manual', btrim(p_registered_by))
      returning access_events.id into v_id;

      return query select v_id, v_ts;
      return;
    exception when unique_violation then
      select e.id, e.identity_id into v_id, v_same
        from public.access_events e
       where e.profile = p_profile
         and e.dedupe_key = public.access_events_dedupe_key(v_type, p_door, v_side, v_ts, c_credential);
      if v_same = p_identity_id then
        return query select v_id, v_ts;
        return;
      end if;
      v_ts := v_ts + interval '1 second';
    end;
  end loop;

  raise exception 'Não foi possível registrar o acesso agora. Tente novamente.'
    using errcode = 'P0001', detail = 'busy';
end $$;

commit;
