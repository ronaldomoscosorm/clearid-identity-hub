-- Acesso manual do Entregador-Motorista.
--
-- O porteiro escolhe a porta, localiza o motorista e registra a passagem na tela
-- "Acesso manual". O registro entra em access_events como "Access granted" com
-- source = 'manual', e por isso aparece nos relatórios de eventos, permanência e
-- evacuação como qualquer outra leitura.
--
--   * access_manual_worker_types: tipos de trabalhador que podem ter acesso manual.
--     Hoje, o Entregador-Motorista de cada cliente (o código muda por cliente; o tipo é
--     reconhecido pelo nome, ou pelo código ENT).
--   * access_manual_register(): grava o acesso. A hora é a do banco, a porta precisa
--     existir nos eventos ou no catálogo de leitoras do cliente e a pessoa precisa ser
--     de um dos tipos acima.
--
-- No acesso manual:
--   * credential     = 'Acesso manual' (é o que aparece na coluna Credencial);
--   * home_site_name = site da portaria onde o acesso foi registrado, e não o site do
--     cadastro do motorista, para o acesso contar no site certo quando a leitora não
--     tem site configurado;
--   * imported_by    = usuário que registrou.
--
-- Requer 20261203120000_reports_worker_type_company.sql. Não altera dados existentes.
begin;

comment on column public.access_events.source is
  'Origem do evento: import (arquivo do Security Center), scsaas ou manual (tela Acesso manual).';

-- ---------------------------------------------------------------------
-- 1) Tipos de trabalhador com acesso manual
-- ---------------------------------------------------------------------
create or replace view public.access_manual_worker_types
  with (security_invoker = true) as
select
  w.profile,
  w.id,
  w.name
from public.worker_types w
where w.is_active
  and (upper(coalesce(w.code, '')) = 'ENT'
    or public.search_text(w.name) like '%entregador%'
    or public.search_text(w.name) like '%motorista%');

comment on view public.access_manual_worker_types is
  'Tipos de trabalhador que podem ter acesso manual: o Entregador-Motorista de cada cliente.';

grant select on public.access_manual_worker_types to authenticated;

-- ---------------------------------------------------------------------
-- 2) Registro do acesso manual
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
                  where r.profile = p_profile and r.door = p_door and r.side = coalesce(v_side, ''))
     and not exists (select 1 from public.access_events e
                      where e.profile = p_profile and e.door = p_door
                        and coalesce(e.side, '') = coalesce(v_side, '')) then
    raise exception 'Porta não encontrada para este cliente.'
      using errcode = 'P0001', detail = 'unknown_door';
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

comment on function public.access_manual_register(text, text, text, text, text, text, text, text, text, text, text) is
  'Registra o acesso manual de um Entregador-Motorista em uma porta: grava em access_events (Access granted, source = manual) com a hora do banco e o usuário que registrou.';

grant execute on function public.access_manual_register(text, text, text, text, text, text, text, text, text, text, text) to authenticated;

commit;
