import { useQuery } from "@tanstack/react-query";
import { argusApi } from "@/lib/argus-client";
import { supabase } from "@/integrations/supabase/client";

const AREAS_PAGE = 200;

/**
 * Regrava no banco o site de cada área de acesso, a partir do ClearID
 * (access_area_sites_sync). Os relatórios usam essa relação para dizer em que site o
 * acesso aconteceu, em vez do site do cadastro da pessoa.
 */
async function syncAreaSites(profile: string): Promise<number> {
  const [sites, areas] = await Promise.all([
    argusApi.listSites(),
    (async () => {
      const all: Awaited<ReturnType<typeof argusApi.listLocations>> = [];
      for (let skip = 0; skip < 10_000; skip += AREAS_PAGE) {
        const page = await argusApi.listLocations({ allSites: true, skip, take: AREAS_PAGE });
        all.push(...page);
        if (page.length < AREAS_PAGE) break;
      }
      return all;
    })(),
  ]);
  const siteName = new Map(sites.map((st) => [st.siteId.toLowerCase(), st.name]));
  const map: Record<string, string> = {};
  for (const a of areas) {
    const site = siteName.get((a.siteId ?? "").toLowerCase());
    if (site && a.name) map[a.name] = site;
  }
  if (Object.keys(map).length === 0) return 0;
  const { data, error } = await supabase.rpc("access_area_sites_sync", {
    p_profile: profile,
    p_areas: map,
  });
  if (error) throw new Error(error.message);
  return data ?? 0;
}

/**
 * Mantém a relação área → site em dia enquanto um relatório de acesso está aberto.
 * `settled` = já tentou (com ou sem sucesso); `failed` = vale a última relação gravada.
 */
export function useAreaSitesSync(profile: string) {
  const q = useQuery({
    queryKey: ["access-area-sites-sync", profile],
    queryFn: () => syncAreaSites(profile),
    enabled: Boolean(profile),
    staleTime: 5 * 60 * 1000,
    retry: 1,
  });
  return { settled: !profile || q.isSuccess || q.isError, failed: q.isError };
}
