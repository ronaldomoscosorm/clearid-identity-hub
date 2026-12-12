-- =====================================================================
-- Visita Express: área padrão de visita e campos obrigatórios do visitante.
--
--   1. user_client_defaults ganha a área padrão de visita do usuário naquele
--      cliente (área do ClearID habilitada para visitas no site padrão dele).
--   2. client_settings ganha as exigências do visitante na Visita Express
--      (e-mail e foto), válidas para todos os usuários do cliente.
--
-- Idempotente: pode ser executado mais de uma vez.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Área padrão de visita por (usuário, cliente)
-- ---------------------------------------------------------------------
alter table public.user_client_defaults
  add column if not exists default_visitor_location_id text,
  add column if not exists default_visitor_location_name text;

comment on column public.user_client_defaults.default_visitor_location_id is
  'Área (location do ClearID) que vem selecionada na Visita Express para o usuário naquele cliente.';
comment on column public.user_client_defaults.default_visitor_location_name is
  'Nome da área padrão de visita (exibição).';

-- ---------------------------------------------------------------------
-- 2) Exigências do visitante na Visita Express, por cliente
-- ---------------------------------------------------------------------
alter table public.client_settings
  add column if not exists visitor_email_required boolean not null default false,
  add column if not exists visitor_photo_required boolean not null default false;

comment on column public.client_settings.visitor_email_required is
  'Visita Express: o e-mail do visitante é obrigatório.';
comment on column public.client_settings.visitor_photo_required is
  'Visita Express: a foto do visitante é obrigatória (exige e-mail, pois o visitante com foto vira identidade).';
