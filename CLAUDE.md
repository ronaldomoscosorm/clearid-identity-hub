# Argus ClearID — console web

@AGENTS.md

Console de cadastro de pessoas, visitas e relatórios de acesso sobre o Genetec ClearID.
Projeto conectado ao Lovable: o que vai para a `main` aparece lá.

## Comandos
- Dev: `npm run dev` (porta 8080). No Claude Code, usar a configuração `dev` de `.claude/launch.json`, nunca o Bash
- Tipos: `npx tsc --noEmit`
- Lint e formato: `npx eslint <arquivos>` e `npx prettier --check <arquivos>`
- Build para o IIS: `npm run build:node` (o `build` padrão gera Cloudflare Workers); passo a passo em `deploy/DEPLOY-IIS.md`
- Não há suíte de testes: validar com tsc, eslint e a tela no navegador

## Stack
TanStack Start (rotas por arquivo), React 19, TypeScript, Vite, Tailwind 4, shadcn/Radix,
React Query 5, Supabase JS. Dependências pelo `bun.lock`; o `bunfig.toml` segura por 24 h
pacotes recém-publicados e nenhuma exceção entra sem confirmação do usuário.

## Onde fica cada coisa
- `src/routes/_authenticated/` — uma tela por arquivo; `src/routes/foto.$token.tsx` é a página pública da campanha de fotos
- `src/routeTree.gen.ts` — gerado; não editar
- `src/components/AppShell.tsx` — menu lateral (`NAV`) e cabeçalho (cliente, site, idioma)
- `src/lib/argus-client.ts` — cliente da ArgusClearId.Api (`argusApi`, `argusFetch`)
- `src/lib/corporatedata-client.ts` — clientes e sites do cabeçalho (CorporateData do Portal Argus)
- `src/lib/i18n-dict.ts` — textos em PT, EN e ES; toda string de tela passa por `useT()`
- `src/integrations/supabase/types.ts` — tipos do banco; atualizar junto com cada migration
- `supabase/migrations/` — SQL do banco (`AAAAMMDDHHMMSS_descricao.sql`); o usuário executa no Supabase
- `docs/manual/` — Manual do Usuário (.docx e .pdf)

## Mapa do código (12/12/2026)
`src/` tem 168 arquivos TS/TSX: 40 rotas, 43 em `lib`, 29 componentes próprios e 46 do shadcn em `components/ui`.

Arquivos de que quase tudo depende (mudança aqui pede `npx tsc --noEmit` no projeto inteiro):
- `lib/argus-client.ts` — 2.738 linhas, importado por 51 arquivos; concentra todos os tipos e chamadas da API
- `lib/i18n.ts` — 55 importadores; junta `i18n-dict.ts` (manual) e `i18n-generated.ts` (gerado)
- `integrations/supabase/client.ts` — 39 importadores: 20 telas, 6 componentes e 12 módulos de `lib`. Não há camada de dados: as telas consultam e gravam no Supabase direto
- `components/AppShell.tsx` — 837 linhas; é onde cliente, site, menu, escopo e padrões do usuário se encontram

Camadas de `lib` (a dependência corre de cima para baixo):
- Base: `argus-env`, `sso-token`, `portal-auth`, `active-site`
- Clientes de API: `argus-client`, `corporatedata-client`
- Sessão e permissão: `current-user` → `menu-tree` → `permissions`, `user-scope`; `tech-auth` abre a sessão técnica do Supabase
- Regras de gravação: `default-rule`, `save-guard` (afastamento, férias, validades), `identity-atomic` (grava pessoa no ClearID e no Supabase com compensação), `supabase-mirror` (espelho das pessoas no Supabase)
- Configuração por cliente: `client-settings`, `user-defaults`, `form-layout`, `special-fields`, `custom-fields`, `identity-labels`, `branding`
- `audit.ts` — toda gravação direta no Supabase registra auditoria com `auditSave` / `auditDelete`

Formulários compartilhados (alterar um muda todas as telas que o usam):
- `IdentityForm.tsx` (1.842 linhas) — `identities.new`, `identities.$id`, `terceirizados.$id`
- `VisitForm.tsx` (1.209 linhas) — `visitas.nova`, `visitas.$id`, `visita-express.index`, `visita-express.$id`
- `CompanyForm.tsx` — as três telas de `empresas`
- `CredentialsDialog.tsx` — pessoa, terceirizado, lista de visitas e `VisitForm`
- `IdentityPicturePanel.tsx` — foto da pessoa, usado também por `PhotoCapture` e `IdentityPictureDialog`

Grupos de telas que andam juntos:
- Relatórios de acesso (`relatorios-eventos`, `relatorios-permanencia`, `relatorios-evacuacao`) — mesmas views, `access-area-sites` e `user-scope`; correção em um costuma valer para os três
- Campos e layout (`campos-personalizados`, `campos-do-site`, `layout-formulario`, `tipos-trabalhador`, `apelidos`) — gravam no Supabase e alimentam o `IdentityForm`
- `importar.tsx` (1.536 linhas) + `lib/import-file.ts` — importação de pessoas por planilha

Sem uso hoje (conferir antes de apagar): `lib/scsaas-client.ts`, `integrations/supabase/auth-middleware.ts`, `integrations/supabase/client.server.ts` e 20 dos 46 componentes de `components/ui`.

## Cliente e site em efeito
- `useActiveProfile()` devolve o cliente (conta ClearID); `useDefaultSiteId()`, o site escolhido no cabeçalho ou o padrão do usuário
- `argusFetch` envia o cliente em `X-ClearId-Environment` e o site em `siteId` + `X-Site-Id`; `allSites: true` consulta sem site
- Trocar o cliente limpa o cache do React Query; trocar o site não invalida nada. Toda consulta que depende de cliente ou site leva os dois na `queryKey`, senão a tela mostra dado do contexto anterior
- Usuário com escopo só vê os sites liberados: filtrar listas com `useUserScope()`
- Validades a vencer (`relatorios-validades`): o site é uma lista de várias escolhas que começa no site do cabeçalho e volta a ele quando o cliente ou o site do cabeçalho mudam. Nenhum marcado = todos os liberados ao usuário. O filtro vale só para pessoas (validades de empresa não têm site) e é aplicado na tela, sem nova pesquisa

## Regras de negócio que atravessam telas
- Site de um acesso (Eventos, Permanência, Evacuação): site da leitora, depois site da área, depois site do cadastro da pessoa. A regra está nas views `access_events_view` e `access_movements_view`
- Pessoa salva sem regra recebe a regra padrão do site dela (`ensureDefaultRule`)
- Menus vêm do perfil do Portal Argus. Tela nova pede três coisas: item em `NAV`, entrada no `MenuCatalog` da ArgusClearId.Api e seed de menu em `PortalArgus/sql/supabase/`

## Visitas e foto do visitante
- O visitante da visita e a pessoa (identidade) são registros separados no ClearID. A visita só se liga à pessoa pelo `identityId` do visitante
- Foto: o `VisitForm` grava na identidade, antes de criar a visita. A foto do visitante só entra no check-in, pela `v4` (multipart); a `VisitService.CheckInAsync` da API busca a foto da identidade vinculada e envia. Sem foto, ou se o ClearID a recusar, o check-in segue pela `v3` em JSON. O resto das visitas usa a `v3` (`VisitApiVersion`)
- Testado em 19/12/2026 só com ClearID simulado; falta confirmar no ClearID real e no Security Center
- O perfil de visita do site tem `pictureSettings.enabled` e `saveInClearId`. Pelo nome, o segundo é o que guarda a foto no ClearID; conferir os dois quando a foto não aparecer
- Período: o Security Center recebe a validade da identidade, não a da visita. `setVisitorAccessPeriod` leva o período à identidade só quando ela é do tipo Visitor; funcionário reaproveitado pelo e-mail fica como está
- Check-in e check-out saem de `checkinTimestampUtc` e `checkoutTimestampUtc`; `visitorState` só traz Active/Inactive
- Visita Express nova faz o check-in dos visitantes logo depois de criada (`VisitForm`, `express && !initial`), e é esse check-in que leva a foto ao visitante. Se o ClearID recusar o check-in, a visita fica agendada e a tela avisa para fazer o check-in em Visitas. A lista da Visita Express mostra só visitantes sem check-in, então a visita nova só aparece nela quando o check-in falha
- O ClearID não altera visita com início próximo ou já passado (403 "The event start date is too close"), e o perfil de visita não tem ajuste para isso. Na Visita Express, sem check-in, a alteração cria uma visita nova com os dados alterados e exclui a anterior (`DELETE /api/visits/{id}`); com check-in, a tela pede check-out e visita nova. Visita cancelada ou encerrada não é recriada. A tela Visitas só mostra o erro. A regra está no `VisitForm` (`isClearIdEditLocked`); a API não muda
- `SiteNotVisitableException`: o site não tem perfil de visita com `plannedVisitAllowed=true`. Há sites de mesmo nome em clientes diferentes (Alphaville na Corteva e na Vylor): conferir a conta antes de mexer no perfil

## Acesso manual e leitoras
- Acesso manual vale só para o tipo Entregador-Motorista (view `access_manual_worker_types`: código `ENT` ou nome com "entregador" ou "motorista") e só em leitora liberada
- A liberação é por leitora (porta + lado), na tela Leitoras: `access_readers.manual_access`, que nasce `false`. Entrada e saída da mesma porta são liberadas separadamente
- A tela lista só as leitoras liberadas do site do cabeçalho; leitora liberada sem site identificado aparece em todos os sites
- Quem garante a regra é a função `access_manual_register`: recusa porta não liberada e pessoa de outro tipo, e usa a hora do banco. Mudança na regra vai na função, não só na tela
- O registro vira evento em `access_events` (`source = 'manual'`, credencial "Acesso manual", `imported_by` = quem registrou) e entra em Eventos; em Permanência e Evacuação, só se a leitora estiver classificada como entrada ou saída
- Em Eventos, o acesso manual se reconhece pela coluna Credencial ("Acesso manual"); o evento é "Access granted", igual a uma leitura comum. A coluna está na tabela da tela, no CSV/Excel e no Ver JSON, que mostra também `source` e `imported_by`
- A classificação em Leitoras vale também para os eventos antigos, porque as views a aplicam na consulta. Sugestão oposta à classificação indica leitora trocada: conferir no local antes de mudar

## Sistemas ao redor
- `../ArgusClearID` — ArgusClearId.Api e ArgusSCSaaS (.NET, Azure DevOps)
- `../PortalArgus` — login/SSO (ArthosMFA), CorporateData e o Portal; `PortalArgus/PortalArgus` é um repositório Git separado
- Supabase (PostgreSQL) — o front lê e grava direto nele
- Rotina de datas (afastamento, férias, reativação) — serviço Windows da solução "A1 - MealManagement" (.NET Framework 4.8), fora de `~/Projects`

## API em produção e rotina de datas
- Endereço da API: `https://argusclearid.portalargus.com.br`. `argusclearidapi.portalargus.com.br` não existe no DNS
- No servidor a API fica em `C:\Arthos\ArgusRestAPI` e valida o JWT com emissor `ArgusMFA` e audiência `ArgusMFAClient`. Os `appsettings` do repositório trazem `ArthosMFA` / `ArthosMFAClient`; não alterar os do servidor, porque o login do Portal depende deles
- A rotina lê `c:\Arthos\Config\ClearId.json`, gera o próprio JWT e chama `POST /api/identities/leave-reactivation/run`. `ApiBaseUrl`, `JwtSecret`, `JwtIssuer` e `JwtAudience` precisam bater com o `appsettings.json` da API no servidor
- Leitura do log da rotina: "An error occurred while sending the request" é endereço ou rede; 401 é chave, emissor ou audiência; 403 é perfil ou site do token
- Comparar chaves só por tamanho e SHA-256, sem exibir o valor

## Produção
- `clearid.portalargus.com.br` e o Supabase são produção. O `.env` local aponta para a API e o banco reais
- Rodando localmente: só consultas. Não confirmar gravações, importações, sincronizações nem nada que envie e-mail
- Teste com usuário simulado: `VITE_DEV_MOCK_USER` e `VITE_DEV_MOCK_MENUS` no `.env` (ficam comentadas; comentar de novo ao terminar) e bloquear na página as chamadas que gravam
- `.env` e planilhas com dados pessoais não entram no Git

## Manual do Usuário
- Editar o `.docx` de `docs/manual/` no lugar e gerar o PDF pelo LibreOffice
- Cada edição ganha uma linha na tabela "Histórico de versões", continuando a numeração
- A cópia oficial fica no SharePoint e é o usuário quem a substitui
