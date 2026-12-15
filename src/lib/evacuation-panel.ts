// Painel de evacuação sem login (moldura do Security Center). A chave da URL é um
// usuário, que vale pelo site padrão que ele tem em cada cliente
// (`user_client_defaults`), o nome de um site ou o siteId do ClearID. Só a contagem
// trafega; nomes de pessoas não são lidos.
import { supabase } from "@/integrations/supabase/client";
import { ensureTechnicalSession } from "./tech-auth";
import { siteKeys } from "./user-scope";

/** Acessos considerados: últimas N horas. */
export const PRESENCE_WINDOW_HOURS = 24;
/** Sem leitura há mais de N horas, a pessoa passa para "a confirmar". */
export const PRESENCE_CONFIRM_HOURS = 12;

const PAGE = 1000;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O nome de site pedido existe em mais de um cliente e a URL não diz qual. */
export class AmbiguousSiteError extends Error {}

export interface EvacuationPanelSite {
  profile: string;
  siteName: string;
  inside: number;
}

type SiteLink = Pick<EvacuationPanelSite, "profile" | "siteName">;

function addLink(links: Map<string, SiteLink>, profile: string, name: string | null | undefined) {
  const siteName = name?.trim();
  if (siteName) links.set(`${profile}\u0000${siteName}`, { profile, siteName });
}

/** Site padrão do usuário em cada cliente. */
async function linksByUser(userKey: string): Promise<SiteLink[]> {
  const keys = [...new Set([userKey, userKey.toLowerCase()])];
  const { data, error } = await supabase
    .from("user_client_defaults")
    .select("profile, default_site_name")
    .in("user_key", keys)
    .not("default_site_name", "is", null);
  if (error) throw new Error(error.message);
  const links = new Map<string, SiteLink>();
  for (const row of data ?? []) addLink(links, row.profile, row.default_site_name);
  return [...links.values()];
}

/** Sites conhecidos: os das áreas de acesso e os padrões de usuários. */
async function knownSites(): Promise<SiteLink[]> {
  const known = new Map<string, SiteLink>();

  const defaults = await supabase
    .from("user_client_defaults")
    .select("profile, default_site_name")
    .not("default_site_name", "is", null);
  if (defaults.error) throw new Error(defaults.error.message);
  for (const row of defaults.data ?? []) addLink(known, row.profile, row.default_site_name);

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("access_area_sites")
      .select("profile, site_name")
      .order("profile")
      .order("area_name")
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const row of data ?? []) addLink(known, row.profile, row.site_name);
    if ((data?.length ?? 0) < PAGE) break;
  }
  return [...known.values()];
}

/**
 * Sites conhecidos cujo nome casa com o pedido: nome completo, nome sem o código final
 * ou só o código. Havendo nome completo igual, vale só ele.
 */
async function linksBySite(name: string): Promise<SiteLink[]> {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return [];
  const loose = (await knownSites()).filter((l) => siteKeys(l.siteName).includes(wanted));
  const exact = loose.filter((l) => l.siteName.toLowerCase() === wanted);
  return exact.length ? exact : loose;
}

/**
 * Site pelo siteId do ClearID. O nome sai de onde o par id/nome está gravado: padrões
 * de usuários, destinatários de relatório e, por último, o site de cadastro nos eventos.
 */
async function linksBySiteId(siteId: string): Promise<SiteLink[]> {
  const ids = [...new Set([siteId, siteId.toLowerCase(), siteId.toUpperCase()])];
  const links = new Map<string, SiteLink>();

  const [defaults, recipients] = await Promise.all([
    supabase
      .from("user_client_defaults")
      .select("profile, default_site_name")
      .in("default_site_id", ids)
      .not("default_site_name", "is", null),
    supabase
      .from("report_recipients")
      .select("profile, site_name")
      .in("site_id", ids)
      .not("site_name", "is", null),
  ]);
  if (defaults.error) throw new Error(defaults.error.message);
  if (recipients.error) throw new Error(recipients.error.message);
  for (const row of defaults.data ?? []) addLink(links, row.profile, row.default_site_name);
  for (const row of recipients.data ?? []) addLink(links, row.profile, row.site_name);
  if (links.size) return [...links.values()];

  const profiles = [...new Set((await knownSites()).map((l) => l.profile))];
  await Promise.all(
    profiles.map(async (profile) => {
      const { data, error } = await supabase
        .from("access_events")
        .select("home_site_name")
        .eq("profile", profile)
        .in("home_site_id", ids)
        .not("home_site_name", "is", null)
        .limit(1);
      if (error) throw new Error(error.message);
      addLink(links, profile, data?.[0]?.home_site_name);
    }),
  );
  return [...links.values()];
}

/**
 * Sites da chave (usuário, nome de site ou siteId), cada um com as pessoas dentro agora.
 * `client` restringe a um cliente; sem ele, um nome de site que exista em mais de um
 * cliente é recusado (AmbiguousSiteError) em vez de somar clientes diferentes.
 */
export async function fetchEvacuationPanel(
  key: string,
  client?: string,
): Promise<EvacuationPanelSite[]> {
  if (!(await ensureTechnicalSession())) throw new Error("Sessão técnica indisponível");

  let links: SiteLink[];
  let byName = false;
  if (GUID.test(key.trim())) {
    links = await linksBySiteId(key.trim());
  } else {
    links = await linksByUser(key);
    if (links.length === 0) {
      links = await linksBySite(key);
      byName = true;
    }
  }
  if (client) {
    const wanted = client.trim().toLowerCase();
    links = links.filter((l) => l.profile.toLowerCase() === wanted);
  } else if (byName && new Set(links.map((l) => l.profile)).size > 1) {
    throw new AmbiguousSiteError();
  }

  const sites = await Promise.all(
    links.map(async ({ profile, siteName }) => {
      const { count, error } = await supabase
        .rpc(
          "access_presence_now",
          {
            p_profile: profile,
            p_window_hours: PRESENCE_WINDOW_HOURS,
            p_confirm_hours: PRESENCE_CONFIRM_HOURS,
          },
          { count: "exact", head: true },
        )
        .eq("status", "inside")
        .eq("site_name", siteName);
      if (error) throw new Error(error.message || "Falha ao contar as pessoas");
      return { profile, siteName, inside: count ?? 0 };
    }),
  );
  return sites.sort((a, b) => b.inside - a.inside || a.siteName.localeCompare(b.siteName));
}
