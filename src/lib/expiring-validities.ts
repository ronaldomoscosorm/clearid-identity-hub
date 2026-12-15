// Validades a vencer de empresas e pessoas. Mesmas regras da rotina de e-mail
// (ValidadesProximasClearId, no MealManagement): campos de data com vencimento ligado,
// janela de amanhã até hoje + N dias e a mesma lista de campos que não são certidão.
import type { QueryClient } from "@tanstack/react-query";
import type { Json } from "@/integrations/supabase/types";
import { supabase } from "@/integrations/supabase/client";
import { argusApi } from "@/lib/argus-client";
import { findColaboradorId } from "@/lib/worker-types";

/** Campos de data que não são certidão. */
const EXCLUDED_FIELDS = new Set([
  "vy_demissao",
  "vy_fimafastamento",
  "vy_fim_ferias",
  "vy_fimferias",
]);

const BATCH = 1000;
/** Pessoas consultadas ao mesmo tempo na API do ClearID. */
const CONCURRENCY = 8;
/** IDs por consulta ao Supabase (limita o tamanho da URL). */
const ID_CHUNK = 60;

export interface FieldLabel {
  name: string;
  displayName: Json;
  override: Json;
}

export interface CompanyValidity {
  id: string;
  company: string;
  taxId: string | null;
  field: FieldLabel;
  /** AAAA-MM-DD */
  date: string;
}

export interface PersonValidity {
  id: string;
  identityId: string;
  company: string | null;
  field: FieldLabel;
  /** AAAA-MM-DD */
  date: string;
}

export interface PersonInfo {
  name: string | null;
  externalId: string | null;
  siteId: string | null;
  siteName: string | null;
}

interface FieldJoin {
  display_name_override: Json;
  definition: { custom_field_name: string; display_name: Json };
}

const FIELD_JOIN =
  "site_custom_fields!inner(profile, display_name_override, definition:custom_field_definitions!inner(custom_field_name, display_name, custom_field_type, expiration_enabled))";

const toField = (f: FieldJoin): FieldLabel => ({
  name: f.definition.custom_field_name,
  displayName: f.definition.display_name,
  override: f.display_name_override,
});

const isCertificate = (r: { site_custom_fields: FieldJoin }) =>
  !EXCLUDED_FIELDS.has(r.site_custom_fields.definition.custom_field_name.toLowerCase());

const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Janela do relatório: de amanhã até hoje + `days`, inclusive. */
export function validityWindow(days: number, today = new Date()): { from: string; to: string } {
  const at = (n: number) =>
    isoDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n));
  return { from: at(1), to: at(days) };
}

/** Dias corridos de hoje até a data (AAAA-MM-DD). */
export function daysUntil(date: string, today = new Date()): number {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round(
    (Date.UTC(y, m - 1, d) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) /
      86_400_000,
  );
}

export async function fetchCompanyValidities(
  profile: string,
  from: string,
  to: string,
): Promise<CompanyValidity[]> {
  type Row = {
    id: string;
    value: string;
    companies: { name: string; tax_id: string | null };
    site_custom_fields: FieldJoin;
  };
  const rows: Row[] = [];
  for (;;) {
    const { data, error } = await supabase
      .from("company_custom_fields")
      .select(`id, value, companies!inner(name, tax_id, profile), ${FIELD_JOIN}`)
      .eq("companies.profile", profile)
      .eq("site_custom_fields.profile", profile)
      .eq("site_custom_fields.definition.custom_field_type", "Date")
      .eq("site_custom_fields.definition.expiration_enabled", true)
      .gte("value", from)
      .lte("value", to)
      .order("value")
      .order("id")
      .range(rows.length, rows.length + BATCH - 1)
      .returns<Row[]>();
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < BATCH) break;
  }
  return rows.filter(isCertificate).map((r) => ({
    id: r.id,
    company: r.companies.name,
    taxId: r.companies.tax_id,
    field: toField(r.site_custom_fields),
    date: r.value,
  }));
}

export async function fetchPersonValidities(
  profile: string,
  from: string,
  to: string,
): Promise<PersonValidity[]> {
  type Row = {
    id: string;
    value: string;
    identities: {
      identity_id: string;
      worker_type_id: string | null;
      clearid_company_name: string | null;
      companies: { name: string } | null;
    };
    site_custom_fields: FieldJoin;
  };
  const types = await supabase
    .from("worker_types")
    .select("id, name, code, argus_worker_type_code")
    .eq("profile", profile);
  if (types.error) throw new Error(types.error.message);
  const colaboradorId = findColaboradorId(types.data ?? []);

  const rows: Row[] = [];
  for (;;) {
    const { data, error } = await supabase
      .from("identity_custom_fields")
      .select(
        `id, value, identities!inner(identity_id, worker_type_id, clearid_company_name, companies(name)), ${FIELD_JOIN}`,
      )
      .eq("site_custom_fields.profile", profile)
      .eq("site_custom_fields.definition.custom_field_type", "Date")
      .eq("site_custom_fields.definition.expiration_enabled", true)
      .gte("value", from)
      .lte("value", to)
      .order("value")
      .order("id")
      .range(rows.length, rows.length + BATCH - 1)
      .returns<Row[]>();
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < BATCH) break;
  }
  return rows.filter(isCertificate).map((r) => {
    const p = r.identities;
    // Mesma regra dos relatórios de acesso: colaborador vale a empresa do ClearID primeiro.
    const isColaborador = !p.worker_type_id || p.worker_type_id === colaboradorId;
    const registered = p.companies?.name ?? null;
    const company = isColaborador
      ? p.clearid_company_name?.trim() || registered
      : registered || p.clearid_company_name?.trim() || null;
    return {
      id: r.id,
      identityId: p.identity_id,
      company,
      field: toField(r.site_custom_fields),
      date: r.value,
    };
  });
}

/** Nome, documento e site pelos eventos de acesso, para quem a API não devolveu. */
async function fetchInfoFromEvents(
  profile: string,
  ids: string[],
): Promise<Map<string, PersonInfo>> {
  const out = new Map<string, PersonInfo>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    let pending = ids.slice(i, i + ID_CHUNK);
    // Cada volta traz até BATCH eventos; quem ainda não apareceu é pedido de novo.
    while (pending.length) {
      const { data, error } = await supabase
        .from("access_events_view")
        .select("identity_id, full_name, external_id, home_site_id, home_site_name")
        .eq("profile", profile)
        .in("identity_id", pending)
        .order("event_timestamp", { ascending: false })
        .limit(BATCH);
      if (error) throw new Error(error.message);
      for (const r of data ?? []) {
        if (!r.identity_id || out.has(r.identity_id)) continue;
        out.set(r.identity_id, {
          name: r.full_name,
          externalId: r.external_id,
          siteId: r.home_site_id,
          siteName: r.home_site_name,
        });
      }
      if ((data?.length ?? 0) < BATCH) break;
      pending = pending.filter((id) => !out.has(id));
    }
  }
  return out;
}

/**
 * Nome, documento e site de cada pessoa. A API do ClearID é a fonte; o que ela não devolver
 * vem dos eventos de acesso. Cada pessoa consultada fica em cache para a próxima pesquisa.
 */
export async function resolvePeople(opts: {
  queryClient: QueryClient;
  profile: string;
  identityIds: string[];
  signal: AbortSignal;
  onProgress: (done: number, total: number) => void;
}): Promise<{ people: Map<string, PersonInfo>; unresolved: number }> {
  const { queryClient, profile, signal, onProgress } = opts;
  const ids = [...new Set(opts.identityIds)];
  const people = new Map<string, PersonInfo>();
  const missing: string[] = [];
  let next = 0;
  let done = 0;
  onProgress(0, ids.length);

  const worker = async () => {
    while (next < ids.length && !signal.aborted) {
      const id = ids[next++];
      try {
        const info = await queryClient.fetchQuery({
          queryKey: ["identity-summary", profile, id],
          queryFn: async (): Promise<PersonInfo> => {
            const p = await argusApi.getIdentitySummary(id, profile);
            const siteId = (p.companyData as { siteId?: string | null } | null)?.siteId ?? null;
            return {
              name: p.displayName || [p.firstName, p.lastName].filter(Boolean).join(" ") || null,
              externalId: p.externalId ?? p.systemData?.externalId ?? null,
              siteId,
              siteName: p.description ?? null,
            };
          },
          staleTime: 10 * 60_000,
          gcTime: 10 * 60_000,
          retry: false,
        });
        people.set(id, info);
      } catch {
        missing.push(id);
      }
      onProgress(++done, ids.length);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  signal.throwIfAborted();

  const incomplete = [...people].filter(([, p]) => !p.name || !p.siteId).map(([id]) => id);
  const lookup = [...missing, ...incomplete];
  if (lookup.length) {
    const fallback = await fetchInfoFromEvents(profile, lookup);
    for (const id of lookup) {
      const a = people.get(id);
      const b = fallback.get(id);
      if (!a && !b) continue;
      people.set(id, {
        name: a?.name || b?.name || null,
        externalId: a?.externalId || b?.externalId || null,
        siteId: a?.siteId || b?.siteId || null,
        siteName: a?.siteId ? a.siteName : (b?.siteName ?? a?.siteName ?? null),
      });
    }
  }
  return { people, unresolved: ids.filter((id) => !people.get(id)?.name).length };
}

/** CPF válido sai formatado; qualquer outro identificador (matrícula) sai como está. */
export function formatPersonDocument(v: string | null): string {
  if (!v) return "";
  const d = v.replace(/\D/g, "");
  if (d.length !== 11 || /[a-z]/i.test(v) || /^(\d)\1+$/.test(d)) return v;
  const digit = (n: number) => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Number(d[i]) * (n + 1 - i);
    return ((sum * 10) % 11) % 10;
  };
  if (digit(9) !== Number(d[9]) || digit(10) !== Number(d[10])) return v;
  return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
}

export function formatCnpj(v: string | null): string {
  if (!v) return "";
  const d = v.replace(/\D/g, "");
  return d.length === 14 ? d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, "$1.$2.$3/$4-$5") : v;
}
