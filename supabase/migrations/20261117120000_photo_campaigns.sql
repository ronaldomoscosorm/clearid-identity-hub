-- =====================================================================
-- CAMPANHAS DE ATUALIZAÇÃO DE FOTO — persistência da API ArgusClearId
-- (antes em SQLite local, arquivo photo-campaigns.db).
--
--   * photo_campaigns: um disparo para um conjunto de identities.
--   * photo_update_tokens: link de uso único por identity. O token bruto
--     nunca é gravado, só o hash SHA-256.
--
-- Acesso exclusivo da API (conexão PostgreSQL direta, EF Core). RLS ligado
-- e sem policies: as tabelas não ficam expostas pela API REST do Supabase.
-- LGPD: contém nome e e-mail da identity.
-- =====================================================================

create table if not exists public.photo_campaigns (
  id                     uuid primary key,
  name                   character varying(200),
  environment            character varying(60) not null,
  account_id             character varying(100),
  created_utc            timestamptz not null,
  created_by             character varying(200),
  total_targets          integer not null,
  sent_count             integer not null,
  skipped_no_email_count integer not null,
  failed_count           integer not null,
  dry_run                boolean not null
);

comment on table public.photo_campaigns is
  'Campanhas de atualização de foto das identities (API ArgusClearId).';

create table if not exists public.photo_update_tokens (
  id                    uuid primary key,
  campaign_id           uuid not null references public.photo_campaigns (id) on delete cascade,
  token_hash            character varying(64) not null,
  identity_id           character varying(100) not null,
  identity_display_name character varying(300),
  identity_email        character varying(320),
  environment           character varying(60) not null,
  status                character varying(20) not null,
  created_utc           timestamptz not null,
  expires_utc           timestamptz not null,
  sent_utc              timestamptz,
  used_utc              timestamptz,
  email_error           character varying(1000)
);

comment on table public.photo_update_tokens is
  'Links de uso único das campanhas de foto; guarda apenas o hash do token (API ArgusClearId).';

create index if not exists ix_photo_update_tokens_campaign_id
  on public.photo_update_tokens (campaign_id);

create unique index if not exists ix_photo_update_tokens_token_hash
  on public.photo_update_tokens (token_hash);

alter table public.photo_campaigns     enable row level security;
alter table public.photo_update_tokens enable row level security;

revoke all on public.photo_campaigns, public.photo_update_tokens from anon, authenticated;
