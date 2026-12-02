# Integração com o Portal Argus — ambiente `rmtecho.com.br`

Guia para uma aplicação usar o Portal Argus do domínio **`rmtecho.com.br`** como login
único (SSO). A aplicação não tem tela de login nem cadastro de usuários: ela lê o cookie
gravado pelo Portal, valida o JWT no servidor e redireciona para o Portal quando não há
sessão.

> **Conferido em 29/11/2026** contra o Portal publicado em `portalargus.rmtecho.com.br`
> (rotas, regra de `returnUrl` e página de logout) e contra o Painel Argus
> (`painelargus.rmtecho.com.br`), que é a aplicação de referência neste ambiente.
>
> Este ambiente é **separado** do `portalargus.com.br`. O cookie de um domínio não chega
> ao outro: uma aplicação integrada aqui precisa estar publicada sob `rmtecho.com.br`.

---

## 1. Endereços do ambiente

| Componente | URL | Uso |
|---|---|---|
| Portal (SPA) | `https://portalargus.rmtecho.com.br` | Páginas `/login` e `/logout`, console `/admin` |
| BFF do Portal | `https://portal.rmtecho.com.br` | API (`/api/me`, permissões de menu) |
| CorporateData | `https://corporatedata.rmtecho.com.br` | Clientes e sites |

| Item | Valor |
|---|---|
| Cookie SSO | `rmtecho_token` — `Domain=.rmtecho.com.br`, `HttpOnly`, `Secure`, `SameSite=Lax` |
| JWT | HS256, `iss` = `ArthosMFA`, `aud` = `ArthosMFAClient` |
| Chave | `Jwt:Key` da ArthosMFA deste ambiente (segredo, só no servidor) |

Mantenha esses valores em configuração, não fixos no código.

---

## 2. Como funciona

```
[sua app]  suaapp.rmtecho.com.br            [Portal]  portalargus.rmtecho.com.br
    │
    │ 1. sem cookie válido
    ├──► /login?returnUrl=<url atual> ─────────►  autentica (senha + MFA)
    │                                             grava o cookie rmtecho_token
    │◄──────────── volta para o returnUrl ◄─────  (Domain=.rmtecho.com.br)
    │
    │ 2. o navegador envia o cookie a todo host *.rmtecho.com.br
    ▼
[servidor da sua app]  valida o JWT com a mesma Jwt:Key  ──►  libera a resposta
```

- O cookie é `HttpOnly`: o JavaScript do navegador **não lê o token**. Quem valida é o
  servidor da aplicação.
- Quem abre a aplicação a partir do Portal já chega com o cookie e não passa pelo login.
- Quem já está logado no Portal e cai em `/login?returnUrl=...` é devolvido direto.

---

## 3. Pré-requisitos

1. **Domínio**: front e API da aplicação publicados em `*.rmtecho.com.br`, com HTTPS.
   Fora desse domínio o cookie não chega (inclui prévias em `lovable.app` e `localhost`).
2. **Aplicação cadastrada** no console (`https://portalargus.rmtecho.com.br/admin/apps`
   → *Nova aplicação*):

   ```json
   {
     "code": "meuapp",
     "displayName": "Meu App",
     "url": "https://meuapp.rmtecho.com.br",
     "allowedRedirectUris": "https://meuapp.rmtecho.com.br/*",
     "isActive": true
   }
   ```

   O `code` é o identificador que aparece na claim `apps` do JWT.
3. **Perfis de acesso** do app cadastrados (`/admin/apps/{id}` → *Novo perfil*) e, se a
   aplicação controla telas por perfil, o catálogo de menus com as permissões.
4. **Usuários** com o app e um perfil concedidos (`/admin/users`).
5. **`Jwt:Key`** da ArthosMFA configurada como segredo no servidor da aplicação.

O console admin exige o app `portal` com o perfil `Administrator`
(`app_profiles` = `portal:Administrator`).

---

## 4. Contrato do JWT

| Claim | Conteúdo |
|---|---|
| `sub` | id numérico do usuário no Portal |
| `unique_name` | e-mail do usuário |
| `role` | role global (`Administrator` / `User`) |
| `apps` | `code` dos apps liberados ao usuário |
| `app_profiles` | pares `code:Perfil` (ex.: `meuapp:Operador`) |
| `argus_sites` | pares `cliente:site` que o usuário enxerga |
| `iss` / `aud` / `exp` | `ArthosMFA` / `ArthosMFAClient` / expiração |

Regras de validação, todas no servidor:

1. `alg` = `HS256` e assinatura conferida com a `Jwt:Key` (bytes UTF-8 da chave).
2. `exp` não vencido (folga de 30 s) e `nbf`, se presente, já válido.
3. `iss` = `ArthosMFA` e `aud` contém `ArthosMFAClient`.
4. `apps` contém o `code` da aplicação (compare sem diferenciar maiúsculas).

Cuidados:

- **Claim com um único valor chega como texto, não como lista.** `apps`,
  `app_profiles`, `argus_sites` e `aud` podem vir como `"meuapp"` ou `["meuapp","outro"]`.
  Normalize para lista antes de comparar.
- **As claims refletem o momento do login.** Perfil ou site concedido depois só entra no
  token no próximo login; para o estado atual use `GET /api/me` (§7).
- **O token expira** (`Jwt:ExpiresMinutes` da ArthosMFA). Aplicações integradas por cookie
  não têm refresh token: token vencido = redirecionar para o login (§6.1).

---

## 5. Validação no servidor

### 5.1. ASP.NET Core

```csharp
var jwt = builder.Configuration.GetSection("Jwt");

builder.Services
    .AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true,           ValidIssuer = jwt["Issuer"],       // ArthosMFA
            ValidateAudience = true,         ValidAudience = jwt["Audience"],   // ArthosMFAClient
            ValidateLifetime = true,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(jwt["Key"]!)),
            ClockSkew = TimeSpan.FromSeconds(30)
        };
        options.Events = new JwtBearerEvents
        {
            // Sem header Authorization, usa o cookie SSO.
            OnMessageReceived = ctx =>
            {
                if (string.IsNullOrEmpty(ctx.Token) &&
                    ctx.Request.Cookies.TryGetValue(jwt["CookieName"] ?? "rmtecho_token", out var token))
                    ctx.Token = token;
                return Task.CompletedTask;
            }
        };
    });

builder.Services.AddAuthorization(o =>
    o.AddPolicy("App:meuapp", p => p.RequireClaim("apps", "meuapp")));

builder.Services.AddCors(o => o.AddPolicy("Portal", p =>
    p.WithOrigins("https://meuapp.rmtecho.com.br")
     .AllowAnyMethod().AllowAnyHeader().AllowCredentials()));
```

```json
"Jwt": { "Issuer": "ArthosMFA", "Audience": "ArthosMFAClient", "CookieName": "rmtecho_token" }
```

A chave vai na variável de ambiente `Jwt__Key`, nunca no `appsettings.json`. Controllers
protegidos com `[Authorize(Policy = "App:meuapp")]`. Perfil do usuário no app:

```csharp
string? profile = User.FindAll("app_profiles").Select(c => c.Value)
    .FirstOrDefault(v => v.StartsWith("meuapp:", StringComparison.OrdinalIgnoreCase))
    ?.Split(':', 2)[1];
```

### 5.2. Node / TypeScript (aplicação com servidor próprio, como o Painel Argus)

A validação roda em função de servidor; a chave vem de `process.env.ARGUS_JWT_KEY` e
nunca entra no bundle do navegador.

```ts
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v == null ? [] : [String(v)]);
const b64url = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")),
    (c) => c.charCodeAt(0));

export async function verifyArgusJwt(token: string, key: string, appCode: string) {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) return null;
  const header = JSON.parse(new TextDecoder().decode(b64url(h)));
  const payload = JSON.parse(new TextDecoder().decode(b64url(p)));
  if (header.alg !== "HS256") return null;

  const cryptoKey = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("HMAC", cryptoKey, b64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;

  const now = Math.floor(Date.now() / 1000);
  if (!(Number(payload.exp) + 30 >= now)) return null;
  if (payload.iss !== "ArthosMFA" || !list(payload.aud).includes("ArthosMFAClient")) return null;

  const code = appCode.toLowerCase();
  if (!list(payload.apps).some((a) => a.toLowerCase() === code)) return null;

  return {
    id: String(payload.sub ?? ""),
    email: String(payload.unique_name ?? ""),
    profile: list(payload.app_profiles).find((v) => v.toLowerCase().startsWith(`${code}:`))?.split(":", 2)[1] ?? null,
    sites: list(payload.argus_sites),
  };
}
```

Toda leitura e gravação de dados passa por função de servidor que chama essa validação
antes de responder. Esconder telas no front é só experiência de uso, não segurança.

---

## 6. Front

### 6.1. Sem sessão ou resposta 401 → login do Portal

```ts
const url = encodeURIComponent(window.location.href);
window.location.assign(`https://portalargus.rmtecho.com.br/login?returnUrl=${url}`);
```

O Portal só devolve o usuário para `rmtecho.com.br`, seus subdomínios, `localhost` e
`127.0.0.1`. Qualquer outro `returnUrl` é ignorado e o usuário fica no dashboard do Portal.

### 6.2. Chamadas à API

Se o front e a API estão em hosts diferentes, envie o cookie em toda chamada:
`fetch(url, { credentials: "include" })` ou `axios` com `withCredentials: true`.

Como o front não lê o token, exponha no seu servidor um endpoint que devolva o usuário
validado (id, e-mail, perfil) para a interface.

### 6.3. Sair

```ts
const back = encodeURIComponent(window.location.origin);
window.location.assign(`https://portalargus.rmtecho.com.br/logout?returnUrl=${back}`);
```

Navegue para a página `/logout` do Portal. Chamar só `POST /api/auth/logout` do BFF apaga
o cookie, mas o Portal segue logado e devolve o usuário sem pedir senha.

---

## 7. API do Portal (BFF `https://portal.rmtecho.com.br`)

O cookie SSO autentica a chamada (`credentials: "include"`).

| Método | Rota | Uso |
|---|---|---|
| GET | `/api/me` | Usuário atual, lido do banco: `id`, `userName`, `name`, `roles`, `sites` e `apps[]` (`code`, `displayName`, `url`, `profile`, `accessProfileId`) |
| GET | `/api/access-profiles/{accessProfileId}/menus` | Permissões do perfil: `[{ menuKey, select, insert, update, delete }]` |
| GET | `/api/sso/authorize?app=<code>&returnUrl=<url>` | Confere acesso ao app e a URL de retorno |

Menu ausente da resposta de permissões = sem acesso. Rotas administrativas (`/api/users`,
`/api/applications`, árvore de menus) são restritas ao administrador do Portal.

---

## 8. Clientes e sites (aplicação multi-cliente)

- Os sites do usuário vêm em `GET /api/me` (`sites`) e na claim `argus_sites`, como pares
  `cliente:site` (ex.: `3:9`). Trate como texto.
- Nomes e dados dos sites vêm do CorporateData, que aceita o mesmo cookie:

| Método | Rota (`https://corporatedata.rmtecho.com.br`) | Uso |
|---|---|---|
| GET | `/api/clientes` | Clientes (`id`, `code`, `name`) |
| GET | `/api/clientes/{clienteId}/sites` | Sites do cliente |

- Filtre os dados por essa lista **no servidor**. Usuário sem sites atribuídos não vê
  nada; nunca libere tudo.

---

## 9. Checklist

**Portal**
- [ ] Aplicação cadastrada com `code`, `url` e `allowedRedirectUris`
- [ ] Perfis (e menus, se usados) cadastrados
- [ ] Usuário de teste com o app e um perfil concedidos

**Servidor da aplicação**
- [ ] Publicado em `*.rmtecho.com.br` com HTTPS
- [ ] `Jwt:Key` em variável de ambiente, igual à da ArthosMFA deste ambiente
- [ ] Lê o cookie `rmtecho_token` e valida assinatura, `exp`, `iss`, `aud` e `apps`
- [ ] Toda rota de dados protegida pela validação
- [ ] Logs em `C:\ProgramData\RM\<Aplicação>\Logs` (backends .NET)

**Front**
- [ ] Sem sessão ou 401 → `/login?returnUrl=` do Portal
- [ ] Chamadas com `credentials: "include"`
- [ ] "Sair" navega para `/logout?returnUrl=` do Portal
- [ ] Nenhum segredo no bundle do navegador

---

## 10. Problemas comuns

| Sintoma | Causa provável | Correção |
|---|---|---|
| Volta sempre para o login do Portal | Aplicação fora de `*.rmtecho.com.br`, ou apontando para o Portal de outro domínio | Publicar no domínio do Portal usado no login |
| Depois do login fica no dashboard do Portal | `returnUrl` fora de `rmtecho.com.br` | Usar a URL publicada da aplicação |
| Cookie chega, mas o servidor recusa (assinatura) | `Jwt:Key` diferente da ArthosMFA | Configurar a mesma chave |
| Cookie chega, mas o servidor recusa (sem acesso ao app) | Usuário sem o app, ou `code` diferente do cadastrado | Conceder o app no Portal; conferir o `code` |
| Funciona e depois de um tempo dá 401 | Token expirado | Redirecionar para o login (§6.1) |
| Perfil ou site novo não aparece | Claims são do momento do login | Ler de `/api/me` ou fazer novo login |
| "Sair" volta logado | Logout feito só pela API | Navegar para `/logout` do Portal (§6.3) |
| API responde 401 só nas chamadas do front | Falta `credentials: "include"` | Ligar nos clientes HTTP |
