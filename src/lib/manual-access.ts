// Acesso manual do Entregador-Motorista: pesquisa do motorista e registro da passagem.
// O registro vira um evento de acesso (access_events, origem "manual") pela função
// access_manual_register, que confere no banco a porta e o tipo da pessoa.
import { argusApi, getClearIdExternalId, type ClearIdIdentity } from "@/lib/argus-client";
import { supabase } from "@/integrations/supabase/client";

/** Tamanho mínimo do texto pesquisado. */
export const MIN_SEARCH = 3;
/** Pesquisa por nome: pessoas lidas do ClearID por página e número de páginas. */
const NAME_PAGE = 200;
const NAME_PAGES = 3;
/** Motoristas mostrados por pesquisa. */
const MAX_SHOWN = 50;
const ID_CHUNK = 100;

export interface DriverHit {
  identityId: string;
  firstName: string;
  lastName: string;
  document: string;
  active: boolean;
  company: string | null;
}

export interface DriverSearch {
  drivers: DriverHit[];
  /** Pessoas encontradas que não são Entregador-Motorista. */
  otherTypes: number;
  /** Há mais pessoas do que as lidas ou as mostradas. */
  truncated: boolean;
}

export interface ManualAccessInput {
  profile: string;
  door: string;
  side: string;
  driver: DriverHit;
  siteName: string;
  siteId: string | null;
  registeredBy: string;
}

const digitsOf = (s: string) => s.replace(/\D/g, "");

/** Texto com algum número é documento; sem número, é nome. */
export const isDocumentSearch = (term: string) => /\d/.test(term);

/**
 * O documento é gravado ora só com números, ora com pontuação. A busca do ClearID é
 * exata, então o que foi digitado é tentado nas formas em que o CPF costuma estar.
 */
function documentVariants(term: string): string[] {
  const typed = term.trim();
  const d = digitsOf(typed);
  const variants = [typed, d];
  if (d.length === 11) {
    variants.push(
      `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`,
      `${d.slice(0, 9)}-${d.slice(9)}`,
    );
  }
  return [...new Set(variants.filter(Boolean))];
}

async function findByDocument(term: string): Promise<ClearIdIdentity[]> {
  const found = await Promise.all(
    documentVariants(term).map((doc) => argusApi.findIdentitiesByExternalId(doc)),
  );
  return found.flat();
}

async function findByName(term: string): Promise<{ people: ClearIdIdentity[]; total: number }> {
  const people: ClearIdIdentity[] = [];
  let total = 0;
  for (let page = 0; page < NAME_PAGES; page++) {
    const { items, total: found } = await argusApi.listIdentities({
      query: term,
      allSites: true,
      skip: page * NAME_PAGE,
      take: NAME_PAGE,
    });
    people.push(...items);
    total = Math.max(found, people.length);
    if (items.length < NAME_PAGE) break;
  }
  return { people, total };
}

/** Tipo e empresa gravados no cadastro local de cada pessoa. */
async function localRecords(ids: string[]) {
  const byId = new Map<string, { workerTypeId: string | null; company: string | null }>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await supabase
      .from("identities")
      .select("identity_id, worker_type_id, companies(name)")
      .in("identity_id", ids.slice(i, i + ID_CHUNK))
      .eq("is_deleted", false);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) {
      byId.set(row.identity_id, {
        workerTypeId: row.worker_type_id,
        company: row.companies?.name ?? null,
      });
    }
  }
  return byId;
}

/** Motoristas que casam com o documento ou o nome; só os tipos com acesso manual. */
export async function searchDrivers(term: string, typeIds: string[]): Promise<DriverSearch> {
  const text = term.trim();
  const byDocument = isDocumentSearch(text);
  const { people, total } = byDocument
    ? await findByDocument(text).then((p) => ({ people: p, total: p.length }))
    : await findByName(text);

  const unique = new Map<string, ClearIdIdentity>();
  for (const p of people)
    if (p.identityId && !unique.has(p.identityId)) unique.set(p.identityId, p);
  const local = await localRecords([...unique.keys()]);
  const allowed = new Set(typeIds);

  const drivers: DriverHit[] = [];
  for (const p of unique.values()) {
    const rec = local.get(p.identityId);
    if (!rec?.workerTypeId || !allowed.has(rec.workerTypeId)) continue;
    drivers.push({
      identityId: p.identityId,
      firstName: (p.firstName ?? "").trim(),
      lastName: (p.lastName ?? "").trim(),
      document: getClearIdExternalId(p).trim(),
      active: String(p.status ?? "").toLowerCase() === "active",
      company: rec.company,
    });
  }
  drivers.sort((a, b) =>
    `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`),
  );
  return {
    drivers: drivers.slice(0, MAX_SHOWN),
    otherTypes: unique.size - drivers.length,
    truncated: drivers.length > MAX_SHOWN || (!byDocument && total > people.length),
  };
}

/** Grava o acesso; devolve o id e a data/hora registrados pelo banco. */
export async function registerManualAccess(input: ManualAccessInput) {
  const { data, error } = await supabase.rpc("access_manual_register", {
    p_profile: input.profile,
    p_door: input.door,
    p_side: input.side,
    p_identity_id: input.driver.identityId,
    p_first_name: input.driver.firstName,
    p_last_name: input.driver.lastName,
    p_external_id: input.driver.document,
    p_site_name: input.siteName,
    p_site_id: input.siteId ?? "",
    p_registered_by: input.registeredBy,
    p_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  if (error) throw new Error(error.message);
  const row = data?.[0];
  if (!row) throw new Error("Registro não confirmado pelo banco.");
  return { eventId: row.event_id, registeredAt: row.registered_at };
}
