import { useSyncExternalStore } from "react";
import { z } from "zod";
import { getConfig } from "./argus-env";
import { getActiveSite } from "./active-site";
import { getSsoToken } from "./sso-token";

// --- Armazenamento: helpers localStorage (padrão) e sessionStorage (override) ---
function lsGet(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, val: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (val) window.localStorage.setItem(key, val);
    else window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
function ssGet(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function ssSet(key: string, val: string) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(key, val);
  } catch {
    /* ignore */
  }
}
function ssRemove(key: string) {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

// --- Site: padrão configurado (localStorage/Configurações) vs seleção da sessão
// (sessionStorage/topbar). O site "em efeito" (usado nas requisições) é o override
// da sessão quando houver, senão o padrão configurado. Alterar o site no topbar
// NÃO altera o padrão salvo em Configurações. ---
const SITE_KEY = "argus.defaultSiteId"; // padrão (persistente)
const SITE_SESSION_KEY = "argus.sessionSiteId"; // override da sessão (topbar)
const siteListeners = new Set<() => void>();
function notifySite() {
  for (const cb of siteListeners) cb();
}

/** Site padrão configurado em Configurações (persistente). */
export function getConfiguredSiteId(): string | null {
  return lsGet(SITE_KEY);
}

/** Grava o site padrão (Configurações) e remove o override da sessão. */
export function setConfiguredSiteId(id: string | null) {
  lsSet(SITE_KEY, id);
  ssRemove(SITE_SESSION_KEY);
  notifySite();
}

/** Remove o site padrão sem mexer na seleção da sessão (topbar). */
export function clearConfiguredSiteId() {
  lsSet(SITE_KEY, null);
  notifySite();
}

/**
 * Define o site da SESSÃO (seletor do topbar). Não altera o padrão de
 * Configurações. `null` = "sem site" explícito (força escolher), gravado como
 * string vazia para sobrepor o padrão.
 */
export function setSessionSiteId(id: string | null) {
  ssSet(SITE_SESSION_KEY, id ?? "");
  notifySite();
}

/** Site em efeito: override da sessão (se houver) senão o padrão configurado. */
export function getDefaultSiteId(): string | null {
  const override = ssGet(SITE_SESSION_KEY);
  if (override !== null) return override || null;
  return getConfiguredSiteId();
}

function subscribeSite(cb: () => void) {
  siteListeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === SITE_KEY) cb();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    siteListeners.delete(cb);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** React hook: site em efeito (sessão ?? padrão). */
export function useDefaultSiteId(): string | null {
  return useSyncExternalStore(
    subscribeSite,
    () => getDefaultSiteId(),
    () => null,
  );
}

/** React hook: site padrão configurado (para Configurações). */
export function useConfiguredSiteId(): string | null {
  return useSyncExternalStore(
    subscribeSite,
    () => getConfiguredSiteId(),
    () => null,
  );
}

// --- AccountId cache (preenchido pelo /api/diagnostics/environment) ---
let cachedAccountId: string | null = null;
const accountIdListeners = new Set<(id: string | null) => void>();

export function getAccountId(): string | null {
  if (cachedAccountId) return cachedAccountId;
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem("argus.accountId");
      if (stored) cachedAccountId = stored;
    } catch {
      /* ignore */
    }
  }
  return cachedAccountId;
}

export function setAccountId(id: string | null) {
  cachedAccountId = id || null;
  if (typeof window !== "undefined") {
    try {
      if (id) window.localStorage.setItem("argus.accountId", id);
      else window.localStorage.removeItem("argus.accountId");
    } catch {
      /* ignore */
    }
  }
  for (const cb of accountIdListeners) cb(cachedAccountId);
}

/** Substitui `{accountId}` em paths por o valor cacheado. */
export function withAccountId(path: string): string {
  const id = getAccountId();
  return id ? path.replace(/\{accountId\}/g, encodeURIComponent(id)) : path;
}

// --- SystemObjectId cache (selecionado nas Configurações) ---
let cachedSystemObjectId: string | null = null;
const SYSTEM_KEY = "argus.systemObjectId";
const systemListeners = new Set<() => void>();

export function getSystemObjectId(): string | null {
  if (cachedSystemObjectId) return cachedSystemObjectId;
  if (typeof window !== "undefined") {
    try {
      const stored = window.localStorage.getItem(SYSTEM_KEY);
      if (stored) cachedSystemObjectId = stored;
    } catch {
      /* ignore */
    }
  }
  return cachedSystemObjectId;
}

export function setSystemObjectId(id: string | null) {
  cachedSystemObjectId = id || null;
  if (typeof window !== "undefined") {
    try {
      if (id) window.localStorage.setItem(SYSTEM_KEY, id);
      else window.localStorage.removeItem(SYSTEM_KEY);
    } catch {
      /* ignore */
    }
  }
  for (const cb of systemListeners) cb();
}

function subscribeSystem(cb: () => void) {
  systemListeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === SYSTEM_KEY) {
      cachedSystemObjectId = e.newValue || null;
      cb();
    }
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    systemListeners.delete(cb);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

export function useSystemObjectId(): string | null {
  return useSyncExternalStore(
    subscribeSystem,
    () => getSystemObjectId(),
    () => null,
  );
}

// --- Perfil ClearID ativo (conta/cliente escolhido POR REQUISIÇÃO) ---
// O backend passou a atender múltiplas contas por "perfil" (rótulo não sigiloso),
// enviado no header X-ClearId-Environment. O front escolhe o perfil (seletor) e
// NÃO envia mais accountId — a conta é derivada do perfil no servidor.
export type ClearIdProfile = { code: string; label: string };

/** Lista de perfis disponíveis. TODO: tornar dinâmica (endpoint/config). */
export const CLEARID_PROFILES: ClearIdProfile[] = [
  { code: "RM", label: "RM" },
  { code: "Corteva", label: "Corteva" },
  { code: "Vylor", label: "Vylor" },
];

const DEFAULT_PROFILE = "RM";
const PROFILE_KEY = "argus.profile"; // padrão (persistente/Configurações)
const PROFILE_SESSION_KEY = "argus.sessionProfile"; // override da sessão (topbar)
const profileListeners = new Set<() => void>();
function notifyProfile() {
  for (const cb of profileListeners) cb();
}

/** Perfil padrão configurado em Configurações. */
export function getDefaultProfile(): string {
  return lsGet(PROFILE_KEY) || DEFAULT_PROFILE;
}

/** Grava o perfil padrão (Configurações) e remove o override da sessão. */
export function setDefaultProfile(code: string | null) {
  lsSet(PROFILE_KEY, code);
  ssRemove(PROFILE_SESSION_KEY);
  notifyProfile();
}

/** Define o perfil da SESSÃO (topbar). Não altera o padrão de Configurações. */
export function setSessionProfile(code: string | null) {
  if (code) ssSet(PROFILE_SESSION_KEY, code);
  else ssRemove(PROFILE_SESSION_KEY);
  notifyProfile();
}

/** Perfil em efeito: override da sessão (se houver) senão o padrão configurado. */
export function getActiveProfile(): string {
  return ssGet(PROFILE_SESSION_KEY) || getDefaultProfile();
}

function subscribeProfile(cb: () => void) {
  profileListeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === PROFILE_KEY) cb();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    profileListeners.delete(cb);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** React hook: perfil em efeito (sessão ?? padrão). */
export function useActiveProfile(): string {
  return useSyncExternalStore(subscribeProfile, getActiveProfile, () => DEFAULT_PROFILE);
}

/** React hook: perfil padrão configurado (para Configurações). */
export function useDefaultProfile(): string {
  return useSyncExternalStore(subscribeProfile, getDefaultProfile, () => DEFAULT_PROFILE);
}

export interface ClearIdSystem {
  systemObjectId: string;
  name: string;
  description?: string | null;
  accountId?: string;
  [k: string]: unknown;
}

export interface ArgusError {
  status: number;
  message: string;
  traceId?: string;
  raw?: unknown;
}

// ---- Importação de identities (planilha CSV/Excel) ----

export interface IdentityImportRow {
  rowNumber: number;
  /** Cliente (perfil) em que a linha foi importada — só em importação com coluna de cliente. */
  cliente?: string;
  action: string; // Created | Updated | Skipped | Failed | WouldCreate | WouldUpdate
  identityId?: string | null;
  externalId?: string | null;
  email?: string | null;
  displayName?: string | null;
  customFieldsSet?: number;
  messages: string[];
  /** Pulada porque a pessoa já existe no ClearID (não é erro). */
  alreadyImported?: boolean;
  /** Motivo de linha pulada pelo modo escolhido (não é erro): alreadyImported | unchanged | notExisting. */
  skipReason?: string | null;
  /** Pessoa existente sem diferenças em relação à planilha. */
  unchanged?: boolean;
  /** Campos que mudariam/mudaram no cadastro existente. */
  changedFields?: string[];
  /** Regra (team) em que a pessoa deve ser incluída após a importação (coluna mapeada). */
  regra?: string | null;
  /** Site resolvido pela Employer para a linha (define as regras de acesso por site). */
  employerSiteId?: string | null;
}

/** Resultado da inclusão nas regras (teams) após a importação. */
export interface ImportTeamSummary {
  name: string;
  teamId?: string | null;
  environment?: string | null;
  /** Identidades enviadas para inclusão. */
  requested: number;
  /** Identidades incluídas (aceitas pelo ClearID). */
  added: number;
  /** Regra não encontrada pelo nome. */
  unresolved?: boolean;
  error?: string | null;
}

/** Erro de uma linha na importação de eventos de acesso. */
export interface AccessEventsImportError {
  line?: number | null;
  message: string;
}

/** Resumo da importação de um arquivo de eventos de acesso (POST /api/access-events/import). */
export interface AccessEventsImportResult {
  profile: string;
  fileName: string;
  dryRun: boolean;
  rows: number;
  imported: number;
  updated: number;
  duplicates: number;
  failed: number;
  from?: string | null;
  to?: string | null;
  unknownEventTypes: string[];
  unresolvedSites: string[];
  errors: AccessEventsImportError[];
}

export interface IdentityImportResult {
  /** Inclusão nas regras (teams) executada após a importação. */
  teams?: ImportTeamSummary[];
  fileName?: string | null;
  environment: string;
  dryRun: boolean;
  detectedColumns: string[];
  unknownColumns: string[];
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  maxRows?: number | null;
  skipExisting?: boolean;
  alreadyImported?: number;
  limitReached?: boolean;
  notProcessed?: number;
  importMode?: "all" | "new" | "changed";
  unchanged?: number;
  selectedRows?: number | null;
  rows: IdentityImportRow[];
}

export interface ImportJob {
  id: string;
  status: "Running" | "Completed" | "Failed";
  fileName?: string | null;
  result?: IdentityImportResult | null;
  error?: string | null;
  createdUtc?: string;
  completedUtc?: string | null;
}

export class ArgusApiError extends Error {
  status: number;
  traceId?: string;
  raw?: unknown;
  constructor(e: ArgusError) {
    super(e.message);
    this.status = e.status;
    this.traceId = e.traceId;
    this.raw = e.raw;
  }
}

/** Evento de janela disparado quando a API responde 401: o AuthGuard reconfere a sessão. */
export const ARGUS_UNAUTHORIZED_EVENT = "argus:unauthorized";

function watchAuth(res: Response): Response {
  if (res.status === 401 && typeof window !== "undefined") {
    window.dispatchEvent(new Event(ARGUS_UNAUTHORIZED_EVENT));
  }
  return res;
}

export /**
 * Authorization com a MESMA precedência do argusFetch: apiKey legado da config,
 * senão o SSO token do localStorage. Usado pelos uploads (multipart) e demais
 * chamadas que montam o fetch à mão — sem isto, quem entra pelo token (sem o
 * cookie SSO) recebia 401 na importação e nos uploads.
 */
function applyAuthHeader(headers: Headers, cfg: { apiKey?: string | null }): void {
  if (cfg.apiKey) {
    headers.set("Authorization", `Bearer ${cfg.apiKey}`);
    return;
  }
  const ssoToken = getSsoToken();
  if (ssoToken) headers.set("Authorization", `Bearer ${ssoToken}`);
}

async function argusFetch<T = unknown>(
  path: string,
  init: RequestInit = {},
  opts: { allSites?: boolean; siteId?: string | null; environment?: string } = {},
): Promise<T> {
  const cfg = getConfig();

  if (!cfg.baseUrl) {
    throw new ArgusApiError({
      status: 0,
      message: "Base URL não configurada",
    });
  }

  let url = cfg.baseUrl.replace(/\/+$/, "") + path;
  // Permite escopar a chamada a um site específico (ex.: o site da pessoa),
  // em vez do site padrão do cabeçalho. Quando o perfil é forçado (opts.environment,
  // ex.: página de Configurações), não herdamos o site da sessão — a chamada fica
  // totalmente desacoplada do estado do topbar.
  const siteIdForQuery = opts.siteId ?? (opts.environment ? null : getDefaultSiteId());
  if (!opts.allSites && siteIdForQuery && !/[?&]siteId=/.test(url)) {
    url += (url.includes("?") ? "&" : "?") + "siteId=" + encodeURIComponent(siteIdForQuery);
  }
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  // Precedência do Bearer:
  //   1) apiKey em config (uso legado — quando o app foi configurado com um
  //      token estático via Configurações). Ainda respeitado.
  //   2) SSO Token do localStorage (fluxo novo — populado por captureTokenFromUrl
  //      após redirect do Portal Argus com #token= no fragment). Substitui o
  //      cookie, que não era propagado entre subdomínios.
  if (cfg.apiKey) {
    headers.set("Authorization", `Bearer ${cfg.apiKey}`);
  } else {
    const ssoToken = getSsoToken();
    if (ssoToken && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${ssoToken}`);
    }
  }
  // Perfil ClearID (conta) por requisição. Não enviamos mais accountId — o
  // backend deriva a conta a partir do perfil (header X-ClearId-Environment).
  // NÃO enviamos mais o X-Argus-Site: o formato do site selecionado no front
  // (code:nome) não casa com o grant (clienteId:siteId) e derrubava TODAS as
  // chamadas com 403. A regra do backend "header ausente → aprova" libera; a
  // autorização fica no app-level (apps=clearid) + policies.
  if (!headers.has("X-ClearId-Environment")) {
    headers.set("X-ClearId-Environment", opts.environment ?? getActiveProfile());
  }
  const systemObjectId = getSystemObjectId();
  if (systemObjectId && !headers.has("X-System-Object-Id")) {
    headers.set("X-System-Object-Id", systemObjectId);
  }
  if (systemObjectId && !/[?&]systemObjectId=/.test(url)) {
    url += (url.includes("?") ? "&" : "?") + "systemObjectId=" + encodeURIComponent(systemObjectId);
  }
  // Ambiente é decidido pelo backend (ArgusClearId.Api). Não forçamos
  // X-ClearId-Environment aqui — enviar "Demo" fazia o backend responder
  // Demo mesmo quando o ambiente configurado era Production.
  if (!opts.allSites && siteIdForQuery && !headers.has("X-Site-Id")) {
    headers.set("X-Site-Id", siteIdForQuery);
  }

  let response: Response;
  try {
    // Salvaguarda: nunca permitir DELETE em /api/identities/* — desativação
    // deve ser sempre via PUT de status para "Inactive". Isso impede que
    // um bug futuro (ou chamada equivocada) exclua registros no ClearID.
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "DELETE" && /\/api\/identities(\/|$|\?)/i.test(path)) {
      throw new ArgusApiError({
        status: 0,
        message:
          "Operação bloqueada: DELETE em /api/identities não é permitido. Use updateIdentity com status='Inactive'.",
      });
    }
    // credentials: "include" garante que o cookie SSO rmtecho_token (HttpOnly, domínio .rmtecho.com.br)
    // viaje até o backend Argus. O `init` do chamador pode sobrescrever se necessário.
    response = watchAuth(await fetch(url, { credentials: "include", ...init, headers }));
  } catch (e) {
    throw new ArgusApiError({
      status: 0,
      message: `Falha de rede ao chamar ${url}: ${(e as Error).message}`,
    });
  }

  const headerTraceId = response.headers.get("x-trace-id") ?? undefined;
  const text = await response.text();
  let body: unknown = text;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      /* keep text */
    }
  }

  if (!response.ok) {
    const bodyObj = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
    // O envelope ApiResponse traz o traceId no corpo; o header é um fallback.
    const traceId =
      headerTraceId ??
      (bodyObj && typeof bodyObj.traceId === "string" ? bodyObj.traceId : undefined);
    const msg =
      (bodyObj && "message" in bodyObj && typeof bodyObj.message === "string"
        ? bodyObj.message
        : null) ??
      (bodyObj && "error" in bodyObj ? String(bodyObj.error) : null) ??
      response.statusText ??
      `HTTP ${response.status}`;
    // Loga o traceId para correlação com os logs do backend (Serilog).
    console.warn(
      `[argus] ${response.status} ${path} — ${msg}${traceId ? ` (traceId ${traceId})` : ""}`,
    );
    throw new ArgusApiError({
      status: response.status,
      message: msg,
      traceId,
      raw: body,
    });
  }

  return body as T;
}

// ---- Identity Service v4 DTOs (alinhados ao backend ArgusClearId.Api) ----

export interface ClearIdCustomField {
  customFieldType?: string;
  customFieldName: string;
  customFieldValue: string;
}

export interface ClearIdIdentity {
  accountId?: string;
  identityId: string;
  eTag?: string;
  description?: string | null;
  status: "Active" | "Inactive" | string;
  firstName: string;
  lastName: string;
  middleName?: string | null;
  displayName?: string | null;
  countryCode?: string | null;
  culture?: string | null;
  email?: string | null;
  identityType?: string | null;
  externalId?: string | null;
  workerTypeCode?: string | null;
  picture?: unknown;
  privateData?: Record<string, unknown> | null;
  companyData?: Record<string, unknown> | null;
  systemData?: {
    externalId?: string | null;
    customFields?: ClearIdCustomField[] | null;
    [k: string]: unknown;
  } | null;
  creationDateUtc?: string;
  lastModificationDateUtc?: string;
  score?: number | null;
}

export interface IdentitySearchResult {
  results?: ClearIdIdentity[] | null;
  totalItems?: number | null;
  skip: number;
  take: number;
}

/** Wrapper retornado pelo backend: { success, message, data } */
interface ApiEnvelope<T> {
  success: boolean;
  message?: string;
  data: T;
}

export interface LeaveReactivationJobStart {
  jobId: string;
  /** true quando a API reaproveitou um job que já estava em execução. */
  reused: boolean;
}

export interface LeaveReactivationItem {
  identityId: string;
  displayName?: string | null;
  email?: string | null;
  siteId?: string | null;
  companyName?: string | null;
  previousStatus?: string | null;
  reason?: string | null;
  /** Reactivated | Cleared | Deactivated | ReasonUpdated | Skipped | Failed */
  action: string;
  message?: string | null;
}

export interface LeaveReactivationResult {
  profile: string;
  dryRun: boolean;
  companyId?: string | null;
  checked: number;
  reactivated: number;
  cleared: number;
  deactivated: number;
  reasonUpdated: number;
  skipped: number;
  failed: number;
  warning?: string | null;
  items: LeaveReactivationItem[];
}

export interface LeaveReactivationJob {
  id: string;
  status: "Running" | "Completed" | "Failed";
  profile: string;
  dryRun: boolean;
  companyId?: string | null;
  result?: LeaveReactivationResult | null;
  error?: string | null;
  createdUtc: string;
  completedUtc?: string | null;
}

/** Payload de criação/edição enviado ao backend. */
export interface IdentityUpsert {
  externalId: string;
  firstName: string;
  lastName: string;
  email: string;
  status: "Active" | "Inactive";
  customFields?: Record<string, string>;
  siteId?: string | null;
  workerTypeCode?: string | null;
  // Campos opcionais preservados ao editar (ClearID PUT é replace
  // completo e pode rejeitar com 400 se omitidos).
  identityType?: string | null;
  description?: string | null;
  countryCode?: string | null;
  culture?: string | null;
  middleName?: string | null;
  displayName?: string | null;
  eTag?: string | null;
  privateData?: Record<string, unknown> | null;
  companyData?: Record<string, unknown> | null;
  systemData?: ClearIdIdentity["systemData"];
}

/**
 * ClearID v4 exige formatos diferentes para criação e atualização: no PUT,
 * externalId/customFields ficam dentro de systemData e eTag é obrigatório.
 */
function assertWorkerTypeCode(code: string | null | undefined) {
  const v = (code ?? "").trim();
  if (!v) {
    throw new ArgusApiError({
      status: 400,
      message: "workerTypeCode é obrigatório (Tipo do Trabalhador).",
    });
  }
  // O ClearID aceita texto livre: o valor é a descrição do tipo cadastrado no Supabase.
}

function normalizeCreateIdentityPayload(data: IdentityUpsert): IdentityUpsert {
  assertWorkerTypeCode(data.workerTypeCode);
  // O documento digitado no formulário (externalId) precisa ir em
  // systemData.externalId: a API só lê esse caminho e, quando ele vem vazio,
  // gera um valor automático ({slug}-{hex}).
  const typedExternalId = (data.externalId ?? "").trim();
  return {
    ...data,
    systemData: {
      ...(data.systemData ?? {}),
      externalId: typedExternalId || getClearIdExternalId(data) || null,
    },
    // Campos personalizados NÃO vão no create (o ClearID rejeita o formato dict
    // aqui). São gravados após a criação via patchIdentityCustomFields.
    customFields: undefined,
    siteId: data.siteId ?? getDefaultSiteId() ?? undefined,
    workerTypeCode: data.workerTypeCode ?? undefined,
    companyData: {
      ...(data.companyData ?? {}),
      ...(data.siteId ? { siteId: data.siteId } : {}),
      workerTypeCode: data.workerTypeCode ?? null,
    },
    status: (typeof data.status === "string"
      ? data.status.toLowerCase()
      : data.status) as IdentityUpsert["status"],
    identityType:
      typeof data.identityType === "string" ? data.identityType.toLowerCase() : data.identityType,
  };
}

function customFieldsToClearIdArray(
  fields?: Record<string, string>,
  existing?: ClearIdCustomField[] | null,
) {
  if (!fields) return undefined;
  const existingByName = new Map((existing ?? []).map((field) => [field.customFieldName, field]));
  const seen = new Set<string>();
  const merged: ClearIdCustomField[] = [];
  for (const [rawName, rawValue] of Object.entries(fields)) {
    const customFieldName = rawName.trim();
    if (!customFieldName) continue;
    seen.add(customFieldName);
    const existingType = existingByName.get(customFieldName)?.customFieldType;
    const typeLc = (existingType ?? "").toLowerCase();
    const value = rawValue ?? "";
    const trimmed = typeof value === "string" ? value.trim() : value;
    // Não envie "" para campos tipados (Date/Boolean/Numeric) — o ClearID
    // rejeita com 400. Preserve o valor original se existir, senão pule.
    const isTypedField =
      typeLc === "date" ||
      typeLc === "datetime" ||
      typeLc === "bool" ||
      typeLc === "boolean" ||
      typeLc === "numeric" ||
      typeLc === "number";
    if (isTypedField && !trimmed) {
      const prev = existingByName.get(customFieldName);
      if (prev && prev.customFieldValue) merged.push(prev);
      continue;
    }
    merged.push({
      customFieldType: existingType,
      customFieldName,
      customFieldValue: rawValue ?? "",
    });
  }
  // Preserva quaisquer campos existentes que não estavam no formulário,
  // já que o PUT do ClearID substitui a lista inteira.
  for (const field of existing ?? []) {
    if (field.customFieldName && !seen.has(field.customFieldName)) {
      merged.push(field);
    }
  }
  return merged;
}

/**
 * Converte valores do formulário em payload PATCH para
 * /api/identities/{id}/custom-fields, respeitando as regras por tipo.
 * Campos vazios viram `null` (limpar). Retorna apenas os que mudaram em
 * relação aos valores atuais.
 */
export function serializeCustomFieldsForPatch(
  defs: ClearIdCustomFieldDef[],
  values: Record<string, string>,
  current?: ClearIdCustomField[] | null,
): CustomFieldPatchValue[] {
  const currentByName = new Map(
    (current ?? []).map((f) => [f.customFieldName, f.customFieldValue ?? ""]),
  );
  const out: CustomFieldPatchValue[] = [];
  for (const def of defs) {
    const name = def.customFieldName;
    if (!(name in values)) continue;
    if (def.isReadOnly) continue;
    const typeLc = (def.customFieldType ?? "").toLowerCase();
    const raw = (values[name] ?? "").trim();
    let serialized: string | null;
    if (!raw) {
      serialized = null;
    } else if (typeLc === "date" || typeLc === "datetime") {
      // Aceita ISO (yyyy-MM-dd) ou dd/MM/yyyy
      const iso = /^\d{4}-\d{2}-\d{2}/.test(raw)
        ? raw.slice(0, 10)
        : (() => {
            const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
            return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
          })();
      if (!iso) continue; // ignora datas inválidas
      serialized = iso;
    } else if (typeLc === "bool" || typeLc === "boolean") {
      serialized = ["true", "1", "yes", "sim"].includes(raw.toLowerCase()) ? "true" : "false";
    } else if (typeLc === "numeric" || typeLc === "number") {
      const cleaned = raw.replace(/[^0-9.\-]/g, "");
      serialized = cleaned || null;
    } else {
      serialized = raw;
    }
    const currentValue = currentByName.get(name);
    const currentNorm = currentValue == null || currentValue === "" ? null : currentValue;
    if (serialized === currentNorm) continue; // não mudou
    out.push({ customFieldName: name, customFieldValue: serialized });
  }
  return out;
}

function toClearIdName(value: string | null | undefined, fallback: string) {
  const raw = value || fallback;
  return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
}

function pickDefined<T extends Record<string, unknown>>(
  source: Record<string, unknown> | null | undefined,
  keys: string[],
): Partial<T> | undefined {
  if (!source) return undefined;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (source[key] !== undefined) out[key] = source[key];
  }
  return Object.keys(out).length ? (out as Partial<T>) : undefined;
}

function sanitizeResourceFilters(value: unknown) {
  if (!Array.isArray(value)) return value;
  return value.map((item) => {
    if (!item || typeof item !== "object") return item;
    const { entityId, entityType, sourceId } = item as Record<string, unknown>;
    return { entityId, entityType, sourceId };
  });
}

function normalizeUpdateIdentityPayload(
  data: IdentityUpsert,
  opts: { requireWorkerType?: boolean } = {},
): Record<string, unknown> {
  if (opts.requireWorkerType !== false) assertWorkerTypeCode(data.workerTypeCode);
  if (!data.eTag) {
    throw new ArgusApiError({
      status: 0,
      message:
        "Não foi possível atualizar: versão da identidade não carregada. Aguarde a foto atualizar e tente novamente.",
    });
  }

  // systemData: preserva apenas campos editáveis não-nulos. Campos derivados/
  // read-only (resourceFilters, horizonId, provisioning, sync) NÃO podem ser
  // enviados no PUT — o ClearID rejeita com 400 (o resourceFilters é recalculado
  // a partir de companyData.siteId). customFields vão via PATCH, não no PUT.
  const READONLY_SYSTEM = new Set([
    "resourceFilters",
    "horizonId",
    "provisioningAttributes",
    "externalSyncSourceId",
    "externalSyncTimeUtc",
    "externalId",
    "customFields",
  ]);
  // Na edição, o documento digitado (externalId) prevalece sobre o valor que
  // veio do ClearID em systemData.externalId (preservado para o PUT completo).
  const typedExternalId = (data.externalId ?? "").trim();
  const systemData: Record<string, unknown> = {
    externalId: typedExternalId || getClearIdExternalId(data),
  };
  for (const [k, v] of Object.entries((data.systemData ?? {}) as Record<string, unknown>)) {
    if (READONLY_SYSTEM.has(k)) continue;
    if (v !== null && v !== undefined) systemData[k] = v;
  }

  const displayName =
    data.displayName ??
    ([data.lastName, data.firstName].filter(Boolean).join(", ") ||
      `${data.firstName} ${data.lastName}`.trim());

  const companyData: Record<string, unknown> = {
    ...(data.companyData ?? {}),
    workerTypeCode: data.workerTypeCode ?? null,
  };
  if (data.siteId) companyData.siteId = data.siteId;

  return {
    systemData,
    companyData,
    privateData: data.privateData ?? undefined,
    description: data.description ?? null,
    status:
      typeof data.status === "string"
        ? data.status.charAt(0).toUpperCase() + data.status.slice(1).toLowerCase()
        : data.status,
    firstName: data.firstName,
    lastName: data.lastName,
    middleName: data.middleName ?? null,
    displayName,
    countryCode: data.countryCode ?? null,
    culture: data.culture ?? null,
    email: data.email,
    identityType: toClearIdName(data.identityType, "Employee"),
    workerTypeCode: data.workerTypeCode ?? null,
    eTag: data.eTag,
  };
}

export interface DiagnosticsResult {
  environment: string;
  clientCode?: string;
  baseUrl?: string;
  backend: { reachable: boolean; latencyMs?: number; status?: number; message?: string };
  checkedAt: string;
}

export interface ClearIdSite {
  siteId: string;
  name: string;
  description?: string | null;
  accountId?: string;
  regionId?: string | null;
  timeZoneId?: string | null;
}

export interface ClearIdTeam {
  teamId: string;
  name: string;
  description?: string | null;
  status?: string | null;
  isDeleted?: boolean;
}

export interface ClearIdTeamMember {
  teamId: string;
  teamName?: string;
  /** Origem do vínculo: "TeamService" (portal/manual), "TPS" (provisionamento automático), "EntraId"… */
  sourceId?: string | null;
  /** Vínculo travado: atribuído por política de provisionamento (não removível manualmente). */
  locked?: boolean | null;
  startDateTimeUtc?: string | null;
  removalDateTimeUtc?: string | null;
  identityId: string;
  identityName?: string | null;
  identityEmail?: string | null;
  identityJobTitle?: string | null;
  identityCompanyName?: string | null;
  identityDepartmentName?: string | null;
}

// ---- Campanha de atualização de foto ----
export interface PhotoCampaignTarget {
  identityId: string;
  displayName: string | null;
  email: string | null;
  status: "Pending" | "Sent" | "Used" | "Failed" | "SkippedNoEmail" | string;
  expiresUtc: string | null;
  sentUtc: string | null;
  usedUtc: string | null;
  error: string | null;
  dryRunLink: string | null;
}
export interface PhotoCampaignResult {
  campaignId: string;
  name: string | null;
  environment: string;
  totalTargets: number;
  sent: number;
  skippedNoEmail: number;
  failed: number;
  dryRun: boolean;
  createdUtc: string;
  targets?: PhotoCampaignTarget[] | null;
}
export interface CreatePhotoCampaign {
  name?: string;
  identityIds?: string[];
  siteId?: string | null;
  accountId?: string | null;
}

export interface ClearIdLocation {
  locationId: string;
  siteId: string;
  accountId?: string;
  name: string;
  description?: string | null;
  visibility?: string | null;
  approvers?: string[];
  owners?: string[];
  siteOwners?: string[];
}

export interface ClearIdCustomFieldDef {
  customFieldName: string;
  displayName?: string | null;
  customFieldType?: string | null;
  isReadOnly?: boolean;
  synchronizationEnabled?: boolean;
  createdBy?: string | null;
  creationDateUtc?: string | null;
  lastModifiedBy?: string | null;
  lastModificationDateUtc?: string | null;
  eTag?: string | null;
  isDeleting?: boolean;
  isDeleted?: boolean;
}

/**
 * Definição unificada — como o backend .NET devolve em GET /api/custom-fields?source=….
 * Contém `storage` + metadados do Supabase (profile, sectionName, attachment).
 */
export interface UnifiedCustomFieldDef {
  customFieldName: string;
  displayName?: string | null;
  customFieldType?: string | null;
  storage: "clearid" | "supabase" | "both";
  profile?: string | null;
  sectionName?: string | null;
  isReadOnly: boolean;
  synchronizationEnabled: boolean;
  isDeleted: boolean;
  eTag?: string | null;
  attachmentEnabled: boolean;
  attachmentAccept?: string | null;
  attachmentRequired: boolean;
}

export interface ClearIdCustomFieldSection {
  sectionName: string;
  identityCustomFields?: Array<{ name: string; index: number }>;
}

/** Section unificada — devolvida por GET /api/custom-fields/sections?source=…. */
export interface UnifiedCustomFieldSection {
  sectionName: string;
  displayName?: string | null;
  index: number;
  storage: "clearid" | "supabase" | "both";
  profile?: string | null;
  fieldNames: string[];
  eTag?: string | null;
}

/** Seção de campos personalizados, já normalizada para a UI. */
export interface CustomFieldSectionSummary {
  sectionName: string;
  displayName: string;
  index: number;
  eTag: string | null;
  fields: { name: string; index: number }[];
}

export interface CustomFieldPatchValue {
  customFieldName: string;
  customFieldValue: string | null;
}

// ---- Credential DTOs ----

export interface CredentialFormat {
  formatId: string;
  name: string;
  description?: string | null;
}

export interface CredentialRecord {
  credentialId?: string;
  identityId?: string;
  formatId?: string;
  formatName?: string | null;
  facilityCode?: string | number | null;
  cardNumber?: string | number | null;
  activationDateUtc?: string | null;
  expirationDateUtc?: string | null;
  status?: string | null;
  name?: string | null;
  description?: string | null;
  expirationMode?: string | null;
  expirationDurationInDays?: number | null;
  [k: string]: unknown;
}

// ---- Visitas ----
export interface VisitProfile {
  visitProfileId: string;
  siteId?: string | null;
  name?: string | null;
  isEnabled?: boolean;
  isDefault?: boolean;
  plannedVisitAllowed?: boolean;
  selfCheckInAllowed?: boolean;
  plannedVisitSettings?: {
    /** Motivos aceitos pelo ClearID. Qualquer outro valor gera 400 na criação. */
    visitReasons?: string[] | null;
  } | null;
}

export interface VisitVisitor {
  visitorId: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  identityId?: string | null;
  registrationCode?: string | null;
  /** Active (dentro) | Inactive (ainda não chegou ou já saiu). */
  visitorState?: string | null;
  checkinTimestampUtc?: string | null;
  checkoutTimestampUtc?: string | null;
}

export interface VisitEvent {
  visitEventId: string;
  visitEventName?: string | null;
  startDateTimeUtc?: string | null;
  endDateTimeUtc?: string | null;
  reason?: string | null;
  siteId?: string | null;
  /** Pending | Approved | Denied | Cancelled | ... */
  status?: string | null;
  requesterId?: string | null;
  eTag?: string | null;
  hosts?: { identityId: string; displayName?: string | null }[] | null;
  visitors?: VisitVisitor[] | null;
  /** Áreas (locations) escolhidas para a visita. */
  visitEventLocations?: { locationId: string }[] | null;
}

/** Área do site habilitada para visitas no ClearID (visit configurations). */
export interface VisitLocation {
  siteId?: string | null;
  locationId: string;
  name?: string | null;
  displayName?: string | null;
  isVisitable?: boolean;
  isPreauthorizable?: boolean;
  /** Área padrão de visitas do site no ClearID. */
  isDefaultVisitLocation?: boolean;
}

// ---- Auditoria de atividades ----
export type AuditAction =
  "created" | "updated" | "deleted" | "imported" | "login" | "logout" | "other" | (string & {});
export interface AuditEvent {
  action: AuditAction;
  entityType?: string | null;
  entityId?: string | null;
  entityLabel?: string | null;
  summary?: string | null;
  details?: Record<string, unknown> | null;
}
export interface AuditEntry {
  id?: number | null;
  occurredAt: string;
  profile?: string | null;
  userName: string;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  entityLabel?: string | null;
  summary?: string | null;
  details?: unknown;
  source: string;
  method?: string | null;
  route?: string | null;
  statusCode?: number | null;
  traceId?: string | null;
  ipAddress?: string | null;
}
export interface AuditSearchParams {
  q?: string;
  userName?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
  allProfiles?: boolean;
}
export interface AuditSearchResult {
  items: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
}

/** Visitante do cadastro do sistema (Supabase, acessado só pelo backend). */
export interface VisitorRecord {
  id: string;
  fullName: string;
  email?: string | null;
  documentNumber?: string | null;
  companyId?: string | null;
  companyName?: string | null;
  identityId?: string | null;
  visitCount: number;
  lastVisitAt?: string | null;
}

export interface VisitorUpsertItem {
  id?: string | null;
  fullName: string;
  email?: string | null;
  documentNumber?: string | null;
  companyId?: string | null;
  companyName?: string | null;
  identityId?: string | null;
}

export interface CreateVisitPayload {
  visitEventName: string;
  startDateTimeUtc: string;
  endDateTimeUtc: string;
  reason: string;
  siteId: string;
  requesterId: string;
  hosts: { identityId: string }[];
  visitors: {
    firstName: string;
    lastName?: string | null;
    email?: string | null;
    identityId?: string | null;
  }[];
  /** Áreas da visita. O ClearID só aceita na criação (não há como trocar depois). */
  visitEventLocations?: { locationId: string }[];
  internalNotes?: string | null;
  visitProfileId?: string | null;
  type?: string | null;
}

/** Atualização de visita: site e solicitante não são alteráveis no ClearID. */
export interface UpdateVisitPayload {
  visitEventName: string;
  startDateTimeUtc: string;
  endDateTimeUtc: string;
  reason?: string | null;
  hosts: { identityId: string }[];
  /** Com `visitorId` edita o visitante; sem ele, adiciona. Os omitidos saem da visita. */
  visitors: {
    visitorId?: string | null;
    firstName: string;
    lastName?: string | null;
    email?: string | null;
    identityId?: string | null;
    registrationCode?: string | null;
  }[];
  /** Versão lida (concorrência); vazio = o backend resolve a atual. */
  eTag?: string | null;
}

export interface CredentialUpsert {
  identityId: string;
  formatId: string;
  facilityCode?: string | null;
  cardNumber: string;
  activationDateUtc?: string | null;
  expirationDateUtc?: string | null;
  name?: string | null;
  description?: string | null;
}

async function unwrap<T>(p: Promise<unknown>): Promise<T> {
  const r = (await p) as ApiEnvelope<T> | T;
  if (r && typeof r === "object" && "data" in (r as Record<string, unknown>)) {
    return (r as ApiEnvelope<T>).data;
  }
  return r as T;
}

// ---- Credential response schema ----

const credentialFieldSchema = z.object({
  name: z.string(),
  value: z.union([z.string(), z.number(), z.null()]).optional(),
});

const credentialFormatSchema = z
  .object({
    formatId: z.string().optional().nullable(),
    facilityCode: z.union([z.string(), z.number(), z.null()]).optional(),
    cardNumber: z.union([z.string(), z.number(), z.null()]).optional(),
    fields: z.array(credentialFieldSchema).optional().nullable(),
  })
  .passthrough();

const credentialStatusSchema = z
  .object({
    state: z.string().optional().nullable(),
    activationDateUtc: z.string().optional().nullable(),
    expirationDateUtc: z.string().optional().nullable(),
    expirationMode: z.string().optional().nullable(),
    expirationDurationInDays: z.number().nullable().optional(),
  })
  .passthrough();

const credentialItemSchema = z
  .object({
    globalId: z.string().optional(),
    credentialId: z.string().optional(),
    identityId: z.string().optional(),
    name: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    credentialType: z.string().nullable().optional(),
    credentialFormat: credentialFormatSchema.optional().nullable(),
    status: credentialStatusSchema.optional().nullable(),
  })
  .passthrough();

const credentialsResponseSchema = z.union([
  z.array(credentialItemSchema),
  z.object({ credentials: z.array(credentialItemSchema).optional().nullable() }).passthrough(),
]);

function fieldValue(
  fields: Array<{ name: string; value?: string | number | null }> | null | undefined,
  name: string,
): string | null {
  if (!fields) return null;
  const found = fields.find((f) => f.name?.toLowerCase() === name.toLowerCase());
  if (!found || found.value == null) return null;
  return String(found.value);
}

export function parseCredentialsResponse(raw: unknown): CredentialRecord[] {
  const parsed = credentialsResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Resposta inválida de credenciais: ${parsed.error.message}`);
  }
  const items = Array.isArray(parsed.data) ? parsed.data : (parsed.data.credentials ?? []);
  return items.map((it) => {
    const fmt = it.credentialFormat ?? undefined;
    const st = it.status ?? undefined;
    const facility =
      fmt?.facilityCode != null && fmt.facilityCode !== ""
        ? String(fmt.facilityCode)
        : fieldValue(fmt?.fields, "FacilityCode");
    const card =
      fmt?.cardNumber != null && fmt.cardNumber !== ""
        ? String(fmt.cardNumber)
        : fieldValue(fmt?.fields, "CardNumber");
    return {
      credentialId: it.credentialId ?? it.globalId,
      identityId: it.identityId,
      formatId: fmt?.formatId ?? undefined,
      facilityCode: facility,
      cardNumber: card,
      name: it.name ?? null,
      description: it.description ?? null,
      activationDateUtc: st?.activationDateUtc ?? null,
      expirationDateUtc: st?.expirationDateUtc ?? null,
      expirationMode: st?.expirationMode ?? null,
      expirationDurationInDays: st?.expirationDurationInDays ?? null,
      status: st?.state ?? null,
    };
  });
}

// ---- API helpers ----

/** Parâmetros do relatório de pessoas. */
export interface IdentityReportParams {
  format: "csv" | "xlsx" | "json";
  siteIds?: string[];
  companies?: string[];
  workerTypeCodes?: string[];
  status?: "all" | "active" | "inactive";
  includeCustomFields?: boolean;
  /** PDF: inclui a foto de cada pessoa. */
  /** Gera também o zip de fotos (identityId + extensão). */
  photoZip?: boolean;
  photoFormat?: "jpeg" | "png";
}

/** Job do relatório de pessoas (GET report/jobs/{id}). */
export interface ReportJob {
  id: string;
  status: "Running" | "Completed" | "Failed";
  client?: string | null;
  format?: string | null;
  fileName?: string | null;
  contentType?: string | null;
  rowCount?: number | null;
  truncated?: boolean;
  error?: string | null;
  createdUtc?: string;
  completedUtc?: string | null;
  hasPhotoZip?: boolean;
  photoZipFileName?: string | null;
  photoCount?: number;
}

/** Página de dados tabulares de um job concluído. */
export interface ReportJobData {
  headers: string[];
  rows: (string | null)[][];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  fileName?: string | null;
  photoZipFileName?: string | null;
  photoCount?: number;
  /** Aviso sobre as fotos (ex.: conversão indisponível no servidor). */
  photoNote?: string | null;
  hasPhotoZip?: boolean;
  truncated?: boolean;
}

/** Fetch autenticado (SSO/apiKey + ambiente ativo) que devolve o envelope JSON da API. */
async function reportFetchJson(path: string, init: RequestInit): Promise<unknown> {
  const cfg = getConfig();
  if (!cfg.baseUrl) throw new ArgusApiError({ status: 0, message: "Base URL não configurada" });
  let url = cfg.baseUrl.replace(/\/+$/, "") + path;
  const headers = new Headers();
  applyAuthHeader(headers, cfg);
  headers.set("X-ClearId-Environment", getActiveProfile());
  headers.set("Accept", "application/json");
  const sys = getSystemObjectId();
  if (sys) {
    headers.set("X-System-Object-Id", sys);
    url += (url.includes("?") ? "&" : "?") + "systemObjectId=" + encodeURIComponent(sys);
  }
  const res = watchAuth(await fetch(url, { ...init, credentials: "include", headers }));
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      (body && typeof body === "object" && (body as { message?: string }).message) ||
      res.statusText;
    throw new ArgusApiError({ status: res.status, message, raw: body });
  }
  return body;
}

/** Fetch autenticado que devolve o corpo binário (download). */
async function reportFetchBlob(path: string): Promise<Blob> {
  const cfg = getConfig();
  if (!cfg.baseUrl) throw new ArgusApiError({ status: 0, message: "Base URL não configurada" });
  let url = cfg.baseUrl.replace(/\/+$/, "") + path;
  const headers = new Headers();
  applyAuthHeader(headers, cfg);
  headers.set("X-ClearId-Environment", getActiveProfile());
  const sys = getSystemObjectId();
  if (sys) {
    headers.set("X-System-Object-Id", sys);
    url += (url.includes("?") ? "&" : "?") + "systemObjectId=" + encodeURIComponent(sys);
  }
  const res = watchAuth(await fetch(url, { credentials: "include", headers }));
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const message =
      (body && typeof body === "object" && (body as { message?: string }).message) ||
      res.statusText;
    throw new ArgusApiError({ status: res.status, message, raw: body });
  }
  return await res.blob();
}

export interface AccessPeriod {
  startUtc: string;
  endUtc: string;
}

/** Datas do ClearID são UTC e podem vir sem o sufixo de fuso. */
function utcMillis(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return Number.isNaN(ms) ? null : ms;
}

/** PUT completo da identidade atual, trocando só os campos de systemData e companyData informados. */
function putIdentitySystemData(
  current: ClearIdIdentity,
  patch: Record<string, unknown>,
  companyPatch?: Record<string, unknown>,
): Promise<ClearIdIdentity> {
  const payload = normalizeUpdateIdentityPayload(
    {
      ...clearIdToFormValues(current),
      identityType: current.identityType ?? "Employee",
      eTag: current.eTag,
      description: current.description ?? undefined,
      countryCode: current.countryCode ?? undefined,
      culture: current.culture ?? undefined,
      middleName: current.middleName ?? undefined,
      displayName: current.displayName ?? undefined,
      privateData: current.privateData ?? undefined,
      companyData: companyPatch
        ? { ...(current.companyData ?? {}), ...companyPatch }
        : (current.companyData ?? undefined),
      systemData: { ...(current.systemData ?? {}), ...patch },
    },
    { requireWorkerType: false },
  );
  return unwrap<ClearIdIdentity>(
    argusFetch(`/api/identities/${encodeURIComponent(current.identityId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  );
}

export const argusApi = {
  /**
   * Inicia a rotina de datas em segundo plano (POST leave-reactivation/jobs).
   * Com `companyId`, avalia só a validade dos colaboradores da empresa (própria e da
   * empresa) — usado ao alterar as datas de validade no cadastro de empresas.
   */
  startLeaveReactivationJob: async (
    opts: { companyId?: string | null; dryRun?: boolean; environment?: string } = {},
  ): Promise<LeaveReactivationJobStart> => {
    const q = new URLSearchParams();
    if (opts.dryRun) q.set("dryRun", "true");
    if (opts.companyId) q.set("companyId", opts.companyId);
    const qs = q.toString();
    return unwrap<LeaveReactivationJobStart>(
      argusFetch(
        `/api/identities/leave-reactivation/jobs${qs ? `?${qs}` : ""}`,
        { method: "POST", body: "{}" },
        {
          environment: opts.environment,
          allSites: true,
        },
      ),
    );
  },
  /** Status/resultado de um job da rotina de datas. */
  getLeaveReactivationJob: async (
    jobId: string,
    environment?: string,
  ): Promise<LeaveReactivationJob> =>
    unwrap<LeaveReactivationJob>(
      argusFetch(
        `/api/identities/leave-reactivation/jobs/${encodeURIComponent(jobId)}`,
        undefined,
        {
          environment,
          allSites: true,
        },
      ),
    ),
  listSites: async (environment?: string): Promise<ClearIdSite[]> => {
    const data = await unwrap<{ sites?: ClearIdSite[] } | ClearIdSite[]>(
      argusFetch(`/api/sites`, undefined, { environment, allSites: true }),
    );
    if (Array.isArray(data)) return data;
    return data?.sites ?? [];
  },

  listSystems: async (environment?: string): Promise<ClearIdSystem[]> => {
    const q = new URLSearchParams();
    const data = await unwrap<{ systems?: unknown[] } | unknown[]>(
      argusFetch(`/api/systems?${q.toString()}`, undefined, { allSites: true, environment }),
    );
    const raw = Array.isArray(data) ? data : (data?.systems ?? []);
    return (raw as Array<Record<string, unknown>>)
      .map((s) => ({
        systemObjectId:
          (s.systemObjectId as string | undefined) ??
          (s.SystemObjectId as string | undefined) ??
          (s.systemId as string | undefined) ??
          (s.id as string | undefined) ??
          "",
        name:
          (s.name as string | undefined) ??
          (s.Name as string | undefined) ??
          (s.displayName as string | undefined) ??
          "",
        description: (s.description as string | undefined) ?? null,
        accountId: s.accountId as string | undefined,
        ...s,
      }))
      .filter((s) => s.systemObjectId);
  },

  listTeams: async (params?: {
    name?: string;
    take?: number;
    allSites?: boolean;
    siteId?: string | null;
    environment?: string;
  }): Promise<ClearIdTeam[]> => {
    const q = new URLSearchParams();
    q.set("includeDeleted", "false");
    q.set("take", String(params?.take ?? 200));
    if (params?.name) q.set("name", params.name);
    const data = await unwrap<{ teams?: ClearIdTeam[] } | ClearIdTeam[]>(
      argusFetch(`/api/teams?${q.toString()}`, undefined, {
        allSites: params?.allSites,
        siteId: params?.siteId,
        environment: params?.environment,
      }),
    );
    if (Array.isArray(data)) return data;
    return data?.teams ?? [];
  },

  /**
   * Todas as regras (teams) do ambiente: sem `siteId` a API pagina (Team Service,
   * `continuation`); segue as páginas até o fim. Com `siteId`, pesquisa pelo site.
   */
  listAllTeams: async (params?: {
    siteId?: string | null;
    environment?: string;
  }): Promise<ClearIdTeam[]> => {
    const out: ClearIdTeam[] = [];
    let continuation: string | null = null;
    for (let i = 0; i < 50; i++) {
      const q = new URLSearchParams();
      q.set("includeDeleted", "false");
      q.set("take", "100");
      if (continuation) q.set("continuation", continuation);
      const data: {
        teams?: ClearIdTeam[];
        continuationToken?: string | null;
        continuation?: string | null;
      } | null = await unwrap(
        argusFetch(`/api/teams?${q.toString()}`, undefined, {
          siteId: params?.siteId,
          environment: params?.environment,
        }),
      );
      const page = data?.teams ?? [];
      out.push(...page);
      continuation = data?.continuationToken ?? data?.continuation ?? null;
      if (!continuation || !page.length || params?.siteId) break;
    }
    const seen = new Set<string>();
    return out.filter((t) => !t.isDeleted && t.teamId && !seen.has(t.teamId) && seen.add(t.teamId));
  },

  listTeamMembers: async (teamId: string, params?: { searchText?: string; count?: number }) => {
    const q = new URLSearchParams();
    q.set("count", String(params?.count ?? 200));
    if (params?.searchText) q.set("searchText", params.searchText);
    const data = await unwrap<{ teamMembers?: ClearIdTeamMember[] } | ClearIdTeamMember[]>(
      argusFetch(`/api/teams/${encodeURIComponent(teamId)}/members?${q.toString()}`),
    );
    if (Array.isArray(data)) return data;
    return data?.teamMembers ?? [];
  },

  /** Locations (áreas) do site informado; sem `siteId`, usa o site padrão da sessão. */
  listLocations: async (params?: {
    skip?: number;
    take?: number;
    siteId?: string | null;
    /** Todas as áreas do cliente, sem restringir ao site padrão do usuário. */
    allSites?: boolean;
  }): Promise<ClearIdLocation[]> => {
    const q = new URLSearchParams();
    q.set("skip", String(params?.skip ?? 0));
    q.set("take", String(params?.take ?? 200));
    const data = await unwrap<{ results?: ClearIdLocation[] } | ClearIdLocation[]>(
      argusFetch(`/api/locations?${q.toString()}`, undefined, {
        siteId: params?.siteId,
        allSites: params?.allSites,
      }),
    );
    if (Array.isArray(data)) return data;
    return data?.results ?? [];
  },

  listCustomFields: async (): Promise<ClearIdCustomFieldDef[]> => {
    const q = new URLSearchParams();
    const data = await unwrap<{ customFields?: ClearIdCustomFieldDef[] } | ClearIdCustomFieldDef[]>(
      argusFetch(`/api/custom-fields?${q.toString()}`, undefined, { allSites: true }),
    );
    if (Array.isArray(data)) return data;
    return data?.customFields ?? [];
  },

  /**
   * Lista unificada — ClearID + Supabase. Backend faz o merge por
   * customFieldName e devolve `storage` em cada item. Use quando quiser
   * substituir a dupla `listCustomFields()` + `supaFieldsQuery`.
   *
   * `source`: clearid (default) | supabase | both | all.
   * `profile`: se omitido, backend usa o header X-ClearId-Environment.
   */
  listCustomFieldsUnified: async (opts?: {
    source?: "clearid" | "supabase" | "both" | "all";
    profile?: string;
    includeDeleted?: boolean;
  }): Promise<UnifiedCustomFieldDef[]> => {
    const q = new URLSearchParams();
    q.set("source", opts?.source ?? "all");
    if (opts?.profile) q.set("profile", opts.profile);
    if (opts?.includeDeleted) q.set("includeDeleted", "true");
    const data = await unwrap<UnifiedCustomFieldDef[]>(
      argusFetch(`/api/custom-fields?${q.toString()}`, undefined, { allSites: true }),
    );
    return Array.isArray(data) ? data : [];
  },

  /**
   * Cria/atualiza campo com storage. Roteia entre ClearID/Supabase/ambos no backend.
   * Substitui `createCustomField` + upsert direto no Supabase.
   */
  upsertCustomFieldUnified: (
    payload: {
      customFieldName?: string;
      displayName: string;
      customFieldType?: string;
      storage: "clearid" | "supabase" | "both";
      profile?: string;
      sectionName?: string | null;
      isReadOnly?: boolean;
      synchronizationEnabled?: boolean;
      eTag?: string | null;
      attachmentEnabled?: boolean;
      attachmentAccept?: string | null;
      attachmentRequired?: boolean;
    },
    method: "POST" | "PUT" = "POST",
    customFieldName?: string,
  ) =>
    unwrap<UnifiedCustomFieldDef>(
      argusFetch(
        method === "POST"
          ? `/api/custom-fields`
          : `/api/custom-fields/${encodeURIComponent(customFieldName ?? payload.customFieldName ?? "")}`,
        { method, body: JSON.stringify(payload) },
        { allSites: true },
      ),
    ),

  /** Delete unificado — `storage` na query decide alvos. */
  deleteCustomFieldUnified: (
    customFieldName: string,
    opts: { storage: "clearid" | "supabase" | "both"; profile?: string },
  ) => {
    const q = new URLSearchParams({ storage: opts.storage });
    if (opts.profile) q.set("profile", opts.profile);
    return unwrap<unknown>(
      argusFetch(
        `/api/custom-fields/${encodeURIComponent(customFieldName)}?${q.toString()}`,
        { method: "DELETE" },
        { allSites: true },
      ),
    );
  },

  /** Cria uma definição de campo personalizado. O nome/tipo são imutáveis depois. */
  createCustomField: (payload: {
    customFieldName: string;
    displayName: string;
    customFieldType: string;
    isReadOnly: boolean;
    synchronizationEnabled: boolean;
  }) =>
    unwrap<ClearIdCustomFieldDef>(
      argusFetch(
        `/api/custom-fields`,
        { method: "POST", body: JSON.stringify(payload) },
        {
          allSites: true,
        },
      ),
    ),

  /** Atualiza uma definição (nome e tipo não são alteráveis pela API). */
  updateCustomField: (
    customFieldName: string,
    payload: {
      displayName: string;
      isReadOnly: boolean;
      synchronizationEnabled: boolean;
      eTag?: string | null;
    },
  ) =>
    unwrap<ClearIdCustomFieldDef>(
      argusFetch(
        `/api/custom-fields/${encodeURIComponent(customFieldName)}`,
        { method: "PUT", body: JSON.stringify(payload) },
        { allSites: true },
      ),
    ),

  /** Remove a definição de campo personalizado da conta. */
  deleteCustomField: (customFieldName: string) =>
    unwrap<unknown>(
      argusFetch(
        `/api/custom-fields/${encodeURIComponent(customFieldName)}`,
        { method: "DELETE" },
        { allSites: true },
      ),
    ),

  /**
   * Lista unificada de sections — ClearID + Supabase, com `storage` por item.
   * Backend faz o merge em GET /api/custom-fields/sections?source=….
   */
  listCustomFieldSectionsUnified: async (opts?: {
    source?: "clearid" | "supabase" | "both" | "all";
    profile?: string;
  }): Promise<UnifiedCustomFieldSection[]> => {
    const q = new URLSearchParams();
    q.set("source", opts?.source ?? "all");
    if (opts?.profile) q.set("profile", opts.profile);
    const data = await unwrap<UnifiedCustomFieldSection[]>(
      argusFetch(`/api/custom-fields/sections?${q.toString()}`),
    );
    return Array.isArray(data) ? data : [];
  },

  /** Upsert section com storage. */
  upsertCustomFieldSectionUnified: (
    payload: {
      sectionName?: string;
      displayName: string;
      index?: number;
      storage: "clearid" | "supabase" | "both";
      profile?: string;
      eTag?: string | null;
    },
    method: "POST" | "PUT" = "POST",
    sectionName?: string,
  ) =>
    unwrap<UnifiedCustomFieldSection>(
      argusFetch(
        method === "POST"
          ? `/api/custom-fields/sections`
          : `/api/custom-fields/sections/${encodeURIComponent(sectionName ?? payload.sectionName ?? "")}`,
        { method, body: JSON.stringify(payload) },
      ),
    ),

  /** Delete section unificado. */
  deleteCustomFieldSectionUnified: (
    sectionName: string,
    opts: { storage: "clearid" | "supabase" | "both"; profile?: string },
  ) => {
    const q = new URLSearchParams({ storage: opts.storage });
    if (opts.profile) q.set("profile", opts.profile);
    return unwrap<unknown>(
      argusFetch(`/api/custom-fields/sections/${encodeURIComponent(sectionName)}?${q.toString()}`, {
        method: "DELETE",
      }),
    );
  },

  /** Lista todas as seções de campos personalizados (nome, exibição, campos). */
  listCustomFieldSections: async (): Promise<CustomFieldSectionSummary[]> => {
    const data = await unwrap<unknown>(argusFetch(`/api/custom-fields/sections`));
    const arr = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
    return arr.map((s) => ({
      sectionName: String(s.identityCustomFieldsSectionName ?? s.sectionName ?? ""),
      displayName: String(
        s.displayName ?? s.identityCustomFieldsSectionName ?? s.sectionName ?? "",
      ),
      index: typeof s.index === "number" ? s.index : 0,
      eTag: typeof s.eTag === "string" ? s.eTag : null,
      fields: Array.isArray(s.identityCustomFields)
        ? (s.identityCustomFields as Record<string, unknown>[]).map((f) => ({
            name: String(f.name ?? ""),
            index: typeof f.index === "number" ? f.index : 0,
          }))
        : [],
    }));
  },

  /**
   * Cria uma seção de campos personalizados. O nome é imutável depois.
   *
   * Atenção: o `index` precisa ser único entre as seções. Se colidir, o backend
   * responde 400 com a mensagem enganosa "Já existe uma section com o nome X"
   * (fala do nome, mas o conflito é do índice).
   */
  createCustomFieldSection: (payload: {
    identityCustomFieldsSectionName: string;
    displayName: string;
    index?: number | null;
    identityCustomFields?: { name: string; index: number }[] | null;
  }) =>
    unwrap<unknown>(
      argusFetch(`/api/custom-fields/sections`, {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    ),

  /**
   * Atualiza a seção. `identityCustomFields` deve conter os campos atuais — o
   * PUT substitui o agrupamento, então omiti-lo esvaziaria a seção.
   */
  updateCustomFieldSection: (
    sectionName: string,
    payload: {
      displayName: string;
      index: number;
      identityCustomFields?: { name: string; index: number }[] | null;
      eTag?: string | null;
    },
  ) =>
    unwrap<unknown>(
      argusFetch(`/api/custom-fields/sections/${encodeURIComponent(sectionName)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    ),

  /** Remove a seção (o agrupamento). Os campos personalizados não são excluídos. */
  deleteCustomFieldSection: (sectionName: string) =>
    unwrap<unknown>(
      argusFetch(`/api/custom-fields/sections/${encodeURIComponent(sectionName)}`, {
        method: "DELETE",
      }),
    ),

  getCustomFieldSection: async (sectionName: string): Promise<ClearIdCustomFieldSection | null> => {
    try {
      const data = await unwrap<ClearIdCustomFieldSection>(
        argusFetch(`/api/custom-fields/sections/${encodeURIComponent(sectionName)}`, undefined, {
          allSites: true,
        }),
      );
      return data ?? null;
    } catch {
      return null;
    }
  },

  /**
   * Grava apenas os campos personalizados alterados. Valores nulos limpam o
   * campo. Nunca envie string vazia para tipos Date/Boolean/Numeric — use
   * null. Este endpoint substitui o PUT completo para salvar documentos.
   */
  patchIdentityCustomFields: (id: string, values: CustomFieldPatchValue[]) =>
    argusFetch<unknown>(`/api/identities/${encodeURIComponent(id)}/custom-fields`, {
      method: "PATCH",
      body: JSON.stringify({ values }),
    }),

  addTeamMembers: (
    teamId: string,
    payload: {
      identityIds: string[];
      sourceId?: string | null;
      startDateTimeUtc?: string | null;
      endDateTimeUtc?: string | null;
      reason?: string;
      siteId?: string | null;
      /** Ambiente (perfil ClearID) da regra — importação por cliente. */
      environment?: string;
    },
  ) =>
    argusFetch<unknown>(
      `/api/teams/${encodeURIComponent(teamId)}/members`,
      {
        method: "POST",
        body: JSON.stringify({
          identityIds: payload.identityIds,
          sourceId: payload.sourceId ?? null,
          startDateTimeUtc: payload.startDateTimeUtc ?? null,
          endDateTimeUtc: payload.endDateTimeUtc ?? null,
          reason: payload.reason ?? "Portal Argus",
        }),
      },
      { siteId: payload.siteId, environment: payload.environment },
    ),

  removeTeamMembers: (
    teamId: string,
    payload: { identityIds: string[]; reason?: string; siteId?: string | null },
  ) =>
    argusFetch<unknown>(
      `/api/teams/${encodeURIComponent(teamId)}/members`,
      {
        method: "DELETE",
        body: JSON.stringify({
          identityIds: payload.identityIds,
          reason: payload.reason ?? "Portal Argus",
        }),
      },
      { siteId: payload.siteId },
    ),

  /** Identidades com o e-mail informado (busca exata, em todos os sites). */
  findIdentitiesByEmail: async (email: string): Promise<ClearIdIdentity[]> => {
    const e = (email ?? "").trim();
    if (!e) return [];
    const { items } = await argusApi.listIdentities({ email: e, allSites: true, take: 20 });
    return items.filter((i) => (i.email ?? "").trim().toLowerCase() === e.toLowerCase());
  },

  /** Identidades com o documento informado (busca exata pelo externalId, em todos os sites). */
  findIdentitiesByExternalId: async (externalId: string): Promise<ClearIdIdentity[]> => {
    const doc = (externalId ?? "").trim();
    if (!doc) return [];
    const q = new URLSearchParams({ externalId: doc, identityType: "Any", take: "10" });
    const data = await unwrap<{ identities?: ClearIdIdentity[] | null } | null>(
      argusFetch(`/api/identities?${q.toString()}`, {}, { allSites: true }),
    );
    return (data?.identities ?? []).filter(
      (i) => getClearIdExternalId(i).trim().toLowerCase() === doc.toLowerCase(),
    );
  },

  /** Regras (teams) vinculadas a uma identidade. */
  getIdentityTeams: async (
    id: string,
    opts?: { siteId?: string | null },
  ): Promise<ClearIdTeamMember[]> => {
    const data = await unwrap<{ teams?: ClearIdTeamMember[] } | ClearIdTeamMember[]>(
      argusFetch(`/api/identities/${encodeURIComponent(id)}/teams`, undefined, {
        siteId: opts?.siteId,
      }),
    );
    if (Array.isArray(data)) return data;
    return data?.teams ?? [];
  },

  /**
   * Garante que a identidade tenha ao menos uma regra: se não tiver nenhuma,
   * atribui `rule`. Sem `rule` (undefined), usa a regra padrão do operador;
   * `null` = não há regra a atribuir para o site da pessoa — nesse caso
   * `missing` indica que ela ficou sem nenhuma.
   *
   * Vínculos automáticos do ClearID (TPS/EntraId, ex.: "Brazil Identities")
   * entram sozinhos segundos após a criação e NÃO contam como "já ter regra":
   * só deixam de receber a regra quem já a tem ou tem alguma regra manual.
   */
  ensureDefaultRule: async (
    id: string,
    rule?: { ruleId: string; ruleName?: string } | null,
  ): Promise<{ assigned: boolean; ruleName?: string; missing?: boolean }> => {
    const cfg = getConfig();
    const target =
      rule === undefined
        ? cfg.defaultRuleId
          ? { ruleId: cfg.defaultRuleId, ruleName: cfg.defaultRuleName }
          : null
        : rule;
    if (!target && rule === undefined) return { assigned: false };
    const teams = await argusApi.getIdentityTeams(id);
    const targetId = target?.ruleId.toLowerCase();
    if (targetId && teams.some((t) => (t.teamId ?? "").toLowerCase() === targetId)) {
      return { assigned: false };
    }
    const manual = teams.filter(
      (t) => !["tps", "entraid"].includes((t.sourceId ?? "").toLowerCase()),
    );
    if (manual.length > 0) return { assigned: false };
    if (!target) return { assigned: false, missing: true };
    await argusApi.addTeamMembers(target.ruleId, { identityIds: [id] });
    return { assigned: true, ruleName: target.ruleName };
  },

  // ---- Campanhas de atualização de foto (admin) ----
  listPhotoCampaigns: async (): Promise<PhotoCampaignResult[]> => {
    const data = await unwrap<PhotoCampaignResult[] | { campaigns?: PhotoCampaignResult[] }>(
      argusFetch(`/api/photo-campaigns`, undefined, { allSites: true }),
    );
    if (Array.isArray(data)) return data;
    return data?.campaigns ?? [];
  },
  getPhotoCampaign: (id: string) =>
    unwrap<PhotoCampaignResult>(
      argusFetch(`/api/photo-campaigns/${encodeURIComponent(id)}`, undefined, { allSites: true }),
    ),
  createPhotoCampaign: (payload: CreatePhotoCampaign) =>
    unwrap<PhotoCampaignResult>(
      argusFetch(
        `/api/photo-campaigns`,
        { method: "POST", body: JSON.stringify(payload) },
        { allSites: true },
      ),
    ),
  updatePhotoCampaign: (id: string, payload: { name?: string | null }) =>
    unwrap<PhotoCampaignResult>(
      argusFetch(
        `/api/photo-campaigns/${encodeURIComponent(id)}`,
        { method: "PUT", body: JSON.stringify(payload) },
        { allSites: true },
      ),
    ),
  deletePhotoCampaign: (id: string) =>
    unwrap<unknown>(
      argusFetch(
        `/api/photo-campaigns/${encodeURIComponent(id)}`,
        { method: "DELETE" },
        { allSites: true },
      ),
    ),

  listIdentities: async (params?: {
    query?: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    company?: string;
    jobTitle?: string;
    department?: string;
    status?: string;
    skip?: number;
    take?: number;
    allSites?: boolean;
    /** Escopa a busca a um site específico (ignora o site padrão). */
    siteId?: string | null;
    workerTypeCode?: string;
  }) => {
    const q = new URLSearchParams();
    q.set("includeDeleted", "false");
    q.set("skip", String(params?.skip ?? 0));
    q.set("take", String(params?.take ?? 50));
    // Em "todos os sites" não há siteId; a API exige ao menos um critério de
    // busca. Sem filtros, usamos um coringa para trazer os primeiros registros.
    const hasCriterion = Boolean(
      params?.query ||
      params?.firstName ||
      params?.lastName ||
      params?.email ||
      params?.company ||
      params?.jobTitle ||
      params?.department ||
      params?.status,
    );
    // Sem critério de texto, usa um coringa para trazer um conjunto base — tanto
    // em "todos os sites" quanto ao filtrar por um site específico (o backend
    // varre esse conjunto e mantém os do site). Sem isso, o filtro por site sem
    // nome não retornava nada.
    const effectiveQuery = params?.query ?? (!hasCriterion ? "*" : undefined);
    if (effectiveQuery) q.set("query", effectiveQuery);
    if (params?.firstName) q.set("firstName", params.firstName);
    if (params?.lastName) q.set("lastName", params.lastName);
    if (params?.email) q.set("email", params.email);
    if (params?.company) q.set("company", params.company);
    if (params?.jobTitle) q.set("jobTitle", params.jobTitle);
    if (params?.department) q.set("department", params.department);
    if (params?.status) q.set("status", params.status.toLowerCase());
    if (params?.workerTypeCode) q.set("workerTypeCode", params.workerTypeCode);
    const data = await unwrap<IdentitySearchResult>(
      argusFetch(
        `/api/identities/search?${q.toString()}`,
        {},
        { allSites: params?.allSites, siteId: params?.siteId },
      ),
    );
    return { items: data.results ?? [], total: data.totalItems ?? data.results?.length ?? 0 };
  },

  getIdentity: (id: string) =>
    unwrap<ClearIdIdentity>(argusFetch(`/api/identities/${encodeURIComponent(id)}`)),

  /** Dados da pessoa sem a foto e sem o site do cabeçalho (consultas em lote). */
  getIdentitySummary: (id: string, environment: string) =>
    unwrap<ClearIdIdentity>(
      argusFetch(
        `/api/identities/${encodeURIComponent(id)}?includePicture=false`,
        {},
        { environment, allSites: true },
      ),
    ),

  createIdentity: (data: IdentityUpsert) =>
    unwrap<ClearIdIdentity>(
      argusFetch(`/api/identities`, {
        method: "POST",
        body: JSON.stringify(normalizeCreateIdentityPayload(data)),
      }),
    ),

  updateIdentity: (id: string, data: IdentityUpsert) =>
    unwrap<ClearIdIdentity>(
      argusFetch(`/api/identities/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(normalizeUpdateIdentityPayload(data)),
      }),
    ),

  deactivateIdentity: async (id: string) => {
    const current = await argusApi.getIdentity(id);
    await argusApi.updateIdentity(id, {
      ...clearIdToFormValues(current),
      status: "Inactive",
      identityType: current.identityType ?? "Employee",
      eTag: current.eTag,
      description: current.description ?? undefined,
      countryCode: current.countryCode ?? undefined,
      culture: current.culture ?? undefined,
      middleName: current.middleName ?? undefined,
      displayName: current.displayName ?? undefined,
      privateData: current.privateData ?? undefined,
      companyData: current.companyData ?? undefined,
      systemData: current.systemData ?? undefined,
    });
  },

  activateIdentity: (id: string) =>
    argusFetch<void>(`/api/identities/${encodeURIComponent(id)}/activate`, { method: "POST" }),

  /**
   * Grava (ISO UTC) ou remove (null) a expiração do controle de acesso
   * (systemData.expirationDateUtc). O PUT do ClearID é um replace completo:
   * reenvia a identidade atual e omite o campo para remover. Não exige tipo
   * de trabalhador — só a data muda.
   */
  setAccessExpiration: async (id: string, expirationUtc: string | null) => {
    const current = await argusApi.getIdentity(id);
    return putIdentitySystemData(current, { expirationDateUtc: expirationUtc });
  },

  /**
   * Leva o período da visita para a validade da identidade do visitante, que é
   * o que o Security Center recebe no titular. Só altera identidades do tipo
   * Visitor: um funcionário reaproveitado pelo e-mail perderia o acesso normal
   * ao fim da visita. Período vigente de outra visita é ampliado, não trocado;
   * `previous` é o período anterior da visita em edição, que pode ser trocado.
   * `companyName` (empresa digitada na visita) vai para companyData.companyName.
   * Devolve true quando a identidade foi alterada.
   */
  setVisitorAccessPeriod: async (
    id: string,
    period: AccessPeriod,
    previous?: AccessPeriod,
    companyName?: string | null,
  ): Promise<boolean> => {
    const current = await argusApi.getIdentity(id);
    if ((current.identityType ?? "").toLowerCase() !== "visitor") return false;

    const from = utcMillis(current.systemData?.activationDateUtc);
    const to = utcMillis(current.systemData?.expirationDateUtc);
    let start = Date.parse(period.startUtc);
    let end = Date.parse(period.endUtc);
    const isPrevious =
      previous !== undefined &&
      from === Date.parse(previous.startUtc) &&
      to === Date.parse(previous.endUtc);
    if (to !== null && to > Date.now() && !isPrevious) {
      start = Math.min(start, from ?? start);
      end = Math.max(end, to);
    }
    const company = companyName?.trim();
    const companyChanged = Boolean(company) && current.companyData?.companyName !== company;
    if (from === start && to === end && !companyChanged) return false;

    await putIdentitySystemData(
      current,
      {
        activationDateUtc: new Date(start).toISOString(),
        expirationDateUtc: new Date(end).toISOString(),
      },
      companyChanged ? { companyName: company } : undefined,
    );
    return true;
  },

  /**
   * Solicita a sincronização das identidades com os sistemas integrados.
   * Deve ser chamado após incluir/alterar uma identity (e seus dados
   * complementares). `siteId` escopa a chamada; por padrão usa o site padrão.
   */
  synchronizeIdentities: (ids: string[], siteId?: string | null) =>
    unwrap<{ totalOfSynchronizedIdentities: number; failedIdentities: string[] }>(
      argusFetch(
        `/api/identities/synchronize`,
        { method: "POST", body: JSON.stringify({ IdentityIds: ids }) },
        { siteId: siteId ?? undefined },
      ),
    ),

  // ---- Credentials ----
  // ---- Visitas ----
  /**
   * Perfis de visita do site. O perfil define os motivos permitidos
   * (`visitReasons`) — o ClearID rejeita motivos fora dessa lista.
   */
  listVisitProfiles: async (siteId: string): Promise<VisitProfile[]> => {
    const data = await unwrap<{ visitProfiles?: VisitProfile[] } | VisitProfile[]>(
      argusFetch(`/api/visit-profiles?siteId=${encodeURIComponent(siteId)}`),
    );
    if (Array.isArray(data)) return data;
    return data?.visitProfiles ?? [];
  },

  /** Áreas do site que podem receber visitas (ClearID, visit configurations). */
  listVisitLocations: async (siteId: string, environment?: string): Promise<VisitLocation[]> => {
    const data = await unwrap<{ locations?: VisitLocation[] } | VisitLocation[]>(
      argusFetch(`/api/sites/${encodeURIComponent(siteId)}/visit-locations`, undefined, {
        siteId,
        environment,
      }),
    );
    const list = Array.isArray(data) ? data : (data?.locations ?? []);
    return list.filter((l) => l.locationId);
  },

  /** Busca visitas. `futureOnly` limita às que ainda vão ocorrer. */
  listVisits: async (params?: {
    searchTerm?: string;
    status?: string;
    identityId?: string;
    futureOnly?: boolean;
    take?: number;
    /** Site das visitas; vazio = site em efeito (topbar). */
    siteId?: string | null;
  }): Promise<VisitEvent[]> => {
    const q = new URLSearchParams();
    q.set("take", String(params?.take ?? 50));
    if (params?.searchTerm) q.set("searchTerm", params.searchTerm);
    if (params?.status) q.set("status", params.status);
    if (params?.identityId) q.set("identityId", params.identityId);
    if (params?.futureOnly) q.set("futureOnly", "true");
    const data = await unwrap<
      { visitEvents?: VisitEvent[]; results?: VisitEvent[] } | VisitEvent[]
    >(argusFetch(`/api/visits?${q.toString()}`, undefined, { siteId: params?.siteId }));
    if (Array.isArray(data)) return data;
    return data?.visitEvents ?? data?.results ?? [];
  },

  getVisit: (visitEventId: string) =>
    unwrap<VisitEvent>(argusFetch(`/api/visits/${encodeURIComponent(visitEventId)}`)),

  /** Registra uma atividade do usuário (gravações do front direto no Supabase, login/logout). */
  logAudit: (event: AuditEvent) =>
    argusFetch<unknown>(
      `/api/audit`,
      { method: "POST", body: JSON.stringify(event) },
      { allSites: true },
    ),

  /** Consulta a auditoria (administrador). */
  searchAudit: async (params: AuditSearchParams): Promise<AuditSearchResult> => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === "" || v === false) continue;
      qs.set(k, String(v));
    }
    const data = await unwrap<AuditSearchResult | null>(
      argusFetch(`/api/audit?${qs.toString()}`, undefined, { allSites: true }),
    );
    return data ?? { items: [], total: 0, page: 1, pageSize: 50 };
  },

  /** Pesquisa visitantes já cadastrados (nome, e-mail ou documento). */
  searchVisitors: async (q: string, take = 20): Promise<VisitorRecord[]> => {
    const qs = new URLSearchParams({ take: String(take) });
    if (q.trim()) qs.set("q", q.trim());
    const data = await unwrap<VisitorRecord[] | null>(argusFetch(`/api/visitors?${qs.toString()}`));
    return data ?? [];
  },

  /** Grava/atualiza os visitantes de uma visita no cadastro (conta uma visita). */
  upsertVisitors: async (
    visitors: VisitorUpsertItem[],
    countVisit = true,
  ): Promise<VisitorRecord[]> => {
    const data = await unwrap<VisitorRecord[] | null>(
      argusFetch(`/api/visitors`, {
        method: "POST",
        body: JSON.stringify({ visitors, countVisit }),
      }),
    );
    return data ?? [];
  },

  createVisit: (payload: CreateVisitPayload) =>
    unwrap<VisitEvent>(
      argusFetch(`/api/visits`, { method: "POST", body: JSON.stringify(payload) }),
    ),

  updateVisit: (visitEventId: string, payload: UpdateVisitPayload) =>
    unwrap<VisitEvent>(
      argusFetch(`/api/visits/${encodeURIComponent(visitEventId)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      }),
    ),

  /** Visitantes da visita — traz o visitorId e o identityId (necessário p/ credencial). */
  listVisitVisitors: async (visitEventId: string): Promise<VisitVisitor[]> => {
    const data = await unwrap<{ visitors?: VisitVisitor[] } | VisitVisitor[]>(
      argusFetch(`/api/visits/${encodeURIComponent(visitEventId)}/visitors`),
    );
    if (Array.isArray(data)) return data;
    return data?.visitors ?? [];
  },

  /** Check-in em lote. `timestampUtc` omitido = agora (decidido pelo ClearID). */
  checkInVisitors: (visitEventId: string, visitorIds: string[]) =>
    unwrap<unknown>(
      argusFetch(`/api/visits/${encodeURIComponent(visitEventId)}/checkin`, {
        method: "POST",
        body: JSON.stringify({ visitorCheckIns: visitorIds.map((visitorId) => ({ visitorId })) }),
      }),
    ),

  /** Check-out em lote. */
  checkOutVisitors: (visitEventId: string, visitorIds: string[]) =>
    unwrap<unknown>(
      argusFetch(`/api/visits/${encodeURIComponent(visitEventId)}/checkout`, {
        method: "POST",
        body: JSON.stringify({ visitorCheckOuts: visitorIds.map((visitorId) => ({ visitorId })) }),
      }),
    ),

  /** Exclui a visita. */
  deleteVisit: (visitEventId: string) =>
    unwrap<unknown>(
      argusFetch(`/api/visits/${encodeURIComponent(visitEventId)}`, { method: "DELETE" }),
    ),

  /** Decisão sobre a visita: approve | deny | cancel. */
  decideVisit: (visitEventId: string, decision: "approve" | "deny" | "cancel", comment?: string) =>
    unwrap<unknown>(
      argusFetch(`/api/visits/${encodeURIComponent(visitEventId)}/${decision}`, {
        method: "POST",
        body: JSON.stringify({ comment: comment ?? null }),
      }),
    ),

  listCredentialFormats: async (): Promise<CredentialFormat[]> => {
    const systemObjectId = getSystemObjectId();
    const q = new URLSearchParams();
    if (systemObjectId) q.set("systemObjectId", systemObjectId);
    const data = await unwrap<
      { credentialFormats?: CredentialFormat[]; formats?: CredentialFormat[] } | CredentialFormat[]
    >(argusFetch(`/api/credentials/formats?${q.toString()}`, undefined, { allSites: true }));
    if (Array.isArray(data)) return data;
    return data?.credentialFormats ?? data?.formats ?? [];
  },

  listCredentials: async (identityId: string): Promise<CredentialRecord[]> => {
    try {
      const data = await unwrap<unknown>(
        argusFetch(`/api/identities/${encodeURIComponent(identityId)}/credentials`),
      );
      return parseCredentialsResponse(data);
    } catch (e) {
      // 404 = identidade sem credenciais cadastradas.
      if (e instanceof ArgusApiError && e.status === 404) return [];
      throw e;
    }
  },

  createCredential: (payload: CredentialUpsert) => {
    const status: Record<string, unknown> = { state: "Active" };
    if (payload.activationDateUtc) {
      status.activationDateUtc = payload.activationDateUtc;
    }
    if (payload.expirationDateUtc) {
      status.expirationDateUtc = payload.expirationDateUtc;
      const start = payload.activationDateUtc ? new Date(payload.activationDateUtc) : new Date();
      const end = new Date(payload.expirationDateUtc);
      if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime())) {
        const days = Math.max(0, Math.round((end.getTime() - start.getTime()) / 86400000));
        status.expirationDurationInDays = days;
      }
    }
    const body: Record<string, unknown> = {
      credentialFormat: {
        formatId: payload.formatId,
        facilityCode: payload.facilityCode ?? null,
        cardNumber: payload.cardNumber,
      },
      name: payload.name ?? `Cred ${payload.cardNumber}`,
      identityId: payload.identityId,
      status,
    };
    if (payload.description) body.description = payload.description;
    return unwrap<CredentialRecord>(
      argusFetch(`/api/credentials`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
  },

  deleteCredential: (credentialId: string) =>
    unwrap<void>(
      argusFetch(`/api/credentials/${encodeURIComponent(credentialId)}`, {
        method: "DELETE",
      }),
    ),

  /** Baixa a foto da identidade como Blob. Retorna null em 404. */
  getIdentityPicture: async (id: string): Promise<Blob | null> => {
    const cfg = getConfig();
    if (!cfg.baseUrl) return null;
    let url = cfg.baseUrl.replace(/\/+$/, "") + `/api/identities/${encodeURIComponent(id)}/picture`;
    const headers = new Headers();
    applyAuthHeader(headers, cfg);
    headers.set("X-ClearId-Environment", getActiveProfile());
    // X-Argus-Site não é enviado (evita 403 por formato incompatível com o grant).
    const sys = getSystemObjectId();
    if (sys) {
      headers.set("X-System-Object-Id", sys);
      url += (url.includes("?") ? "&" : "?") + "systemObjectId=" + encodeURIComponent(sys);
    }
    const res = watchAuth(await fetch(url, { credentials: "include", headers }));
    if (res.status === 404) return null;
    if (!res.ok) throw new ArgusApiError({ status: res.status, message: res.statusText });
    return await res.blob();
  },

  /** Envia uma nova foto (JPEG) para a identidade. */
  uploadIdentityPicture: async (id: string, blob: Blob): Promise<void> => {
    const cfg = getConfig();
    if (!cfg.baseUrl) throw new ArgusApiError({ status: 0, message: "Base URL não configurada" });
    let url = cfg.baseUrl.replace(/\/+$/, "") + `/api/identities/${encodeURIComponent(id)}/picture`;
    const form = new FormData();
    form.append("picture", blob, "capture.jpg");
    const headers = new Headers();
    applyAuthHeader(headers, cfg);
    headers.set("X-ClearId-Environment", getActiveProfile());
    // X-Argus-Site não é enviado (evita 403 por formato incompatível com o grant).
    const sys = getSystemObjectId();
    if (sys) {
      headers.set("X-System-Object-Id", sys);
      url += (url.includes("?") ? "&" : "?") + "systemObjectId=" + encodeURIComponent(sys);
    }
    const res = watchAuth(
      await fetch(url, { method: "POST", credentials: "include", headers, body: form }),
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ArgusApiError({ status: res.status, message: text || res.statusText });
    }
  },

  /**
   * Importa identities a partir de uma planilha CSV/Excel via
   * POST /api/identities/import (multipart, campo `file`). `dryRun` simula
   * sem gravar. Retorna o log completo por linha.
   */
  importIdentities: async (
    file: File,
    opts?: { dryRun?: boolean; updateAfastamentoOnly?: boolean },
  ): Promise<IdentityImportResult> => {
    const cfg = getConfig();
    if (!cfg.baseUrl) throw new ArgusApiError({ status: 0, message: "Base URL não configurada" });
    let url = cfg.baseUrl.replace(/\/+$/, "") + `/api/identities/import`;
    const qs: string[] = [];
    if (opts?.dryRun) qs.push("dryRun=true");
    if (opts?.updateAfastamentoOnly) qs.push("updateAfastamentoOnly=true");
    if (qs.length) url += "?" + qs.join("&");
    const form = new FormData();
    form.append("file", file, file.name);
    const headers = new Headers();
    applyAuthHeader(headers, cfg);
    headers.set("X-ClearId-Environment", getActiveProfile());
    // X-Argus-Site não é enviado (evita 403 por formato incompatível com o grant).
    const sys = getSystemObjectId();
    if (sys) {
      headers.set("X-System-Object-Id", sys);
      url += (url.includes("?") ? "&" : "?") + "systemObjectId=" + encodeURIComponent(sys);
    }
    const res = watchAuth(
      await fetch(url, { method: "POST", credentials: "include", headers, body: form }),
    );
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const message =
        (body && typeof body === "object" && (body as { message?: string }).message) ||
        res.statusText;
      throw new ArgusApiError({ status: res.status, message, raw: body });
    }
    return body && typeof body === "object" && "data" in body
      ? (body as { data: IdentityImportResult }).data
      : (body as IdentityImportResult);
  },

  /**
   * Importa relatórios de eventos de acesso do Security Center (CSV/XLSX) para o
   * Supabase via POST /api/access-events/import (multipart, campo `files`).
   * `dryRun` simula sem gravar. Retorna um resumo por arquivo.
   */
  importAccessEvents: async (
    files: File[],
    opts?: { dryRun?: boolean },
  ): Promise<AccessEventsImportResult[]> => {
    const cfg = getConfig();
    if (!cfg.baseUrl) throw new ArgusApiError({ status: 0, message: "Base URL não configurada" });
    let url = cfg.baseUrl.replace(/\/+$/, "") + `/api/access-events/import`;
    if (opts?.dryRun) url += "?dryRun=true";
    const form = new FormData();
    for (const f of files) form.append("files", f, f.name);
    const headers = new Headers();
    applyAuthHeader(headers, cfg);
    headers.set("X-ClearId-Environment", getActiveProfile());
    const res = watchAuth(
      await fetch(url, { method: "POST", credentials: "include", headers, body: form }),
    );
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const message =
        (body && typeof body === "object" && (body as { message?: string }).message) ||
        res.statusText;
      throw new ArgusApiError({ status: res.status, message, raw: body });
    }
    return (
      (body && typeof body === "object" && "data" in body
        ? (body as { data: AccessEventsImportResult[] }).data
        : (body as AccessEventsImportResult[])) ?? []
    );
  },

  /**
   * Inicia a importação em BACKGROUND (assíncrona). Devolve o `jobId`; consulte
   * o andamento com `getImportJob`. Evita timeout de gateway em lotes grandes.
   */
  startImportAsync: async (
    file: File,
    opts?: {
      dryRun?: boolean;
      updateAfastamentoOnly?: boolean;
      /** Máximo de registros processados no lote (vazio = todos). */
      maxRows?: number | null;
      /** O que executar: todos, apenas novos ou apenas alterados. */
      importMode?: "all" | "new" | "changed";
      /** Linhas (numeração da planilha) a processar; vazio = todas. */
      rowNumbers?: number[];
      /** Cliente (perfil ClearID) da importação; default: o ativo. */
      environment?: string;
    },
  ): Promise<string> => {
    const cfg = getConfig();
    if (!cfg.baseUrl) throw new ArgusApiError({ status: 0, message: "Base URL não configurada" });
    let url = cfg.baseUrl.replace(/\/+$/, "") + `/api/identities/import`;
    const qs: string[] = ["async=true"];
    if (opts?.dryRun) qs.push("dryRun=true");
    if (opts?.updateAfastamentoOnly) qs.push("updateAfastamentoOnly=true");
    if (opts?.maxRows && opts.maxRows > 0) qs.push("maxRows=" + Math.floor(opts.maxRows));
    if (opts?.importMode) qs.push("importMode=" + opts.importMode);
    url += "?" + qs.join("&");
    const form = new FormData();
    form.append("file", file, file.name);
    if (opts?.rowNumbers?.length) form.append("rowNumbers", opts.rowNumbers.join(","));
    const headers = new Headers();
    applyAuthHeader(headers, cfg);
    headers.set("X-ClearId-Environment", opts?.environment ?? getActiveProfile());
    const sys = getSystemObjectId();
    if (sys) {
      headers.set("X-System-Object-Id", sys);
      url += "&systemObjectId=" + encodeURIComponent(sys);
    }
    const res = watchAuth(
      await fetch(url, { method: "POST", credentials: "include", headers, body: form }),
    );
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const message =
        (body && typeof body === "object" && (body as { message?: string }).message) ||
        res.statusText;
      throw new ArgusApiError({ status: res.status, message, raw: body });
    }
    const data = (
      body && typeof body === "object" && "data" in body ? (body as { data: unknown }).data : body
    ) as { jobId?: string } | null;
    if (!data?.jobId) throw new ArgusApiError({ status: 0, message: "jobId ausente na resposta." });
    return data.jobId;
  },

  /** Consulta o status de um job de importação assíncrono. */
  getImportJob: async (jobId: string, environment?: string): Promise<ImportJob> => {
    const cfg = getConfig();
    if (!cfg.baseUrl) throw new ArgusApiError({ status: 0, message: "Base URL não configurada" });
    const url =
      cfg.baseUrl.replace(/\/+$/, "") + `/api/identities/import/jobs/${encodeURIComponent(jobId)}`;
    const headers = new Headers();
    applyAuthHeader(headers, cfg);
    headers.set("X-ClearId-Environment", environment ?? getActiveProfile());
    const res = watchAuth(await fetch(url, { method: "GET", credentials: "include", headers }));
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const message =
        (body && typeof body === "object" && (body as { message?: string }).message) ||
        res.statusText;
      throw new ArgusApiError({ status: res.status, message, raw: body });
    }
    return body && typeof body === "object" && "data" in body
      ? (body as { data: ImportJob }).data
      : (body as ImportJob);
  },

  // ---------- Relatório de pessoas (job assíncrono: csv/xlsx/json + zip de fotos) ----------

  /** Dispara a geração do relatório de pessoas em background; devolve o jobId. */
  startIdentityReportJob: async (params: IdentityReportParams): Promise<string> => {
    const q = new URLSearchParams();
    q.set("format", params.format);
    if (params.siteIds?.length) q.set("siteIds", params.siteIds.join(","));
    if (params.companies?.length) q.set("companies", params.companies.join("|"));
    if (params.workerTypeCodes?.length) q.set("workerTypeCodes", params.workerTypeCodes.join("|"));
    if (params.status && params.status !== "all") q.set("status", params.status);
    q.set("includeCustomFields", params.includeCustomFields === false ? "false" : "true");
    q.set("photoZip", params.photoZip ? "true" : "false");
    if (params.photoFormat) q.set("photoFormat", params.photoFormat);
    const body = await reportFetchJson(`/api/identities/report?${q.toString()}`, {
      method: "POST",
    });
    const data = (body as { data?: { jobId?: string } }).data;
    if (!data?.jobId) throw new ArgusApiError({ status: 0, message: "Resposta sem jobId." });
    return data.jobId;
  },

  /** Status do job do relatório. */
  getReportJob: async (jobId: string): Promise<ReportJob> => {
    const body = await reportFetchJson(`/api/identities/report/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
    });
    return (body as { data: ReportJob }).data;
  },

  /** Dados tabulares (paginados) de um job concluído, para a tabela em tela. */
  getReportJobData: async (
    jobId: string,
    page: number,
    pageSize: number,
  ): Promise<ReportJobData> => {
    const body = await reportFetchJson(
      `/api/identities/report/jobs/${encodeURIComponent(jobId)}/data?page=${page}&pageSize=${pageSize}`,
      { method: "GET" },
    );
    return (body as { data: ReportJobData }).data;
  },

  /** Arquivo do relatório (csv/xlsx/json) de um job concluído. */
  downloadReportJobFile: (jobId: string): Promise<Blob> =>
    reportFetchBlob(`/api/identities/report/jobs/${encodeURIComponent(jobId)}/download`),

  /** Zip de fotos de um job concluído com photoZip=true. */
  downloadReportJobPhotos: (jobId: string): Promise<Blob> =>
    reportFetchBlob(`/api/identities/report/jobs/${encodeURIComponent(jobId)}/photos`),

  /**
   * Diagnóstico: chama GET /api/diagnostics/test-connection. O backend define
   * o ambiente atual (demo/prod) — o frontend apenas exibe.
   */
  diagnostics: async (): Promise<DiagnosticsResult> => {
    const cfg = getConfig();
    const start = performance.now();
    try {
      const [conn, env] = await Promise.all([
        argusFetch<Record<string, unknown>>(`/api/diagnostics/test-connection`),
        argusFetch<Record<string, unknown>>(`/api/diagnostics/environment`).catch(() => null),
      ]);
      const latencyMs = Math.round(performance.now() - start);
      const connBody = (
        conn &&
        typeof conn === "object" &&
        "data" in conn &&
        conn.data &&
        typeof conn.data === "object"
          ? (conn.data as Record<string, unknown>)
          : conn
      ) as Record<string, unknown>;
      const envBody = (
        env && typeof env === "object" && "data" in env && env.data && typeof env.data === "object"
          ? (env.data as Record<string, unknown>)
          : (env ?? {})
      ) as Record<string, unknown>;
      const environment =
        (envBody.environment as string | undefined) ??
        (connBody.environment as string | undefined) ??
        "—";
      const clientCode =
        (envBody.accountId as string | undefined) ??
        (envBody.AccountId as string | undefined) ??
        (envBody.clientCode as string | undefined);
      // Não cacheamos mais o accountId: a conta é derivada do perfil no backend.
      const message =
        (conn?.message as string | undefined) ?? (connBody.message as string | undefined);
      return {
        environment,
        clientCode,
        baseUrl: cfg.baseUrl,
        backend: { reachable: true, latencyMs, status: 200, message },
        checkedAt: new Date().toISOString(),
      };
    } catch (e) {
      const err = e as ArgusApiError;
      return {
        environment: "—",
        baseUrl: cfg.baseUrl,
        backend: { reachable: false, status: err.status, message: err.message },
        checkedAt: new Date().toISOString(),
      };
    }
  },
};

// ---- Helpers de mapeamento ClearID ↔ formulário ----

export function customFieldsToRecord(cf?: ClearIdCustomField[] | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of cf ?? [])
    if (f.customFieldName) out[f.customFieldName] = f.customFieldValue ?? "";
  return out;
}

export function getClearIdExternalId(
  i:
    | Pick<ClearIdIdentity, "externalId" | "systemData">
    | Pick<IdentityUpsert, "externalId" | "systemData">,
): string {
  const systemExternalId = i.systemData?.externalId;
  if (typeof systemExternalId === "string" && systemExternalId.trim()) return systemExternalId;
  return i.externalId ?? "";
}

export function clearIdToFormValues(i: ClearIdIdentity): IdentityUpsert & { identityId: string } {
  const company = (i.companyData ?? null) as Record<string, unknown> | null;
  const siteIdFromCompany =
    company && typeof company.siteId === "string" ? (company.siteId as string) : undefined;
  const workerTypeFromCompany =
    company && typeof company.workerTypeCode === "string"
      ? (company.workerTypeCode as string)
      : undefined;
  return {
    identityId: i.identityId,
    externalId: getClearIdExternalId(i),
    firstName: i.firstName ?? "",
    lastName: i.lastName ?? "",
    email: i.email ?? "",
    status: (String(i.status ?? "").toLowerCase() === "inactive" ? "Inactive" : "Active") as
      "Active" | "Inactive",
    customFields: customFieldsToRecord(i.systemData?.customFields),
    // Site conforme o ClearID: companyData.siteId (onde é gravado) → topo →
    // systemData.siteId. Se nenhum existir, fica indefinido (o form pede escolha).
    siteId:
      siteIdFromCompany ??
      (i as unknown as { siteId?: string }).siteId ??
      (i.systemData as { siteId?: string } | null | undefined)?.siteId ??
      undefined,
    workerTypeCode: workerTypeFromCompany ?? i.workerTypeCode ?? undefined,
    // Dados aninhados/adicionais preservados para o formulário completo.
    middleName: i.middleName ?? undefined,
    displayName: i.displayName ?? undefined,
    description: i.description ?? undefined,
    countryCode: i.countryCode ?? undefined,
    culture: i.culture ?? undefined,
    privateData: i.privateData ?? undefined,
    companyData: i.companyData ?? undefined,
  };
}
