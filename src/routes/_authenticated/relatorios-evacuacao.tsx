import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Clock, FileSpreadsheet, Printer, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { argusApi, useActiveProfile } from "@/lib/argus-client";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { dateLocale, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { useUserScope } from "@/lib/user-scope";
import { PresenceGateScene } from "@/components/PresenceGateScene";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const Route = createFileRoute("/_authenticated/relatorios-evacuacao")({
  head: () => ({ meta: [{ title: "Evacuação — Argus ClearID" }] }),
  component: EvacuationReportPage,
});

type PresentRow = Database["public"]["Functions"]["access_presence_now"]["Returns"][number];
type GroupBy = "company" | "door";

/** Valor do item "Todos" no dropdown (o Select não aceita valor vazio). */
const ALL = "__all__";

const BATCH = 1000;
const AREAS_PAGE = 200;
/** Acessos considerados: últimas N horas. */
const WINDOW_HOURS = 24;
/** Sem leitura há mais de N horas, a pessoa passa para "a confirmar". */
const CONFIRM_HOURS = 12;
/** Último evento recebido há mais de N minutos = dados atrasados (alerta em destaque). */
const STALE_DATA_MINUTES = 15;
const REFRESH_MS = 60_000;

const pad = (n: number) => String(n).padStart(2, "0");

const escapeHtml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );

const areaKey = (s: string) => s.trim().toLowerCase();

/** Pessoas dentro e a confirmar de todo o cliente; o site é resolvido pela área do acesso. */
async function fetchPresent(profile: string): Promise<PresentRow[]> {
  const all: PresentRow[] = [];
  for (;;) {
    const { data, error, count } = await supabase
      .rpc(
        "access_presence_now",
        { p_profile: profile, p_window_hours: WINDOW_HOURS, p_confirm_hours: CONFIRM_HOURS },
        { count: "exact" },
      )
      .order("site_name")
      .order("full_name")
      .order("person_key")
      .range(all.length, all.length + BATCH - 1);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    all.push(...data);
    if (all.length >= (count ?? 0)) break;
  }
  return all;
}

/** Todas as áreas do cliente no ClearID, cada uma com o site a que pertence. */
async function fetchAllAreas() {
  const all: Awaited<ReturnType<typeof argusApi.listLocations>> = [];
  for (let skip = 0; skip < 10_000; skip += AREAS_PAGE) {
    const page = await argusApi.listLocations({ allSites: true, skip, take: AREAS_PAGE });
    all.push(...page);
    if (page.length < AREAS_PAGE) break;
  }
  return all;
}

/** Horário do evento mais recente gravado para o cliente: até onde a lista enxerga. */
async function fetchLatestEventAt(profile: string): Promise<string | null> {
  const { data, error } = await supabase
    .from("access_events")
    .select("event_timestamp")
    .eq("profile", profile)
    .order("event_timestamp", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  return data?.[0]?.event_timestamp ?? null;
}

/** Leitoras usadas na janela que ainda não têm classificação gravada (valem pelo lado). */
async function countUnclassifiedReaders(profile: string): Promise<number> {
  const since = new Date(Date.now() - WINDOW_HOURS * 3_600_000).toISOString();
  const [seen, catalog] = await Promise.all([
    supabase
      .from("access_readers_view")
      .select("door, side")
      .eq("profile", profile)
      .gte("last_event_at", since)
      .limit(BATCH),
    supabase
      .from("access_readers")
      .select("door, side, direction")
      .eq("profile", profile)
      .not("direction", "is", null)
      .limit(BATCH),
  ]);
  if (seen.error) throw new Error(seen.error.message);
  if (catalog.error) throw new Error(catalog.error.message);
  const classified = new Set((catalog.data ?? []).map((c) => `${c.door}\u0000${c.side}`));
  return (seen.data ?? []).filter((r) => !classified.has(`${r.door ?? ""}\u0000${r.side ?? ""}`))
    .length;
}

function EvacuationReportPage() {
  const { t, lang } = useT();
  const locale = dateLocale(lang);
  const activeProfile = useActiveProfile();
  // Mesma regra do topbar: usuário real só vê os sites com grant para o cliente ativo.
  const { filterSites, restrictByUser } = useUserScope();

  const [siteSel, setSiteSel] = useState<string>(ALL);
  const [groupBy, setGroupBy] = useState<GroupBy>("company");
  // Relógio da tela, para a idade dos dados andar sem nova consulta.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    setSiteSel(ALL);
  }, [activeProfile]);

  const sitesQuery = useQuery({
    queryKey: ["clearid-sites", activeProfile],
    queryFn: () => argusApi.listSites(),
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  // Se o ClearID falhar, valem os sites que aparecem nos eventos do cliente.
  const catalogQuery = useQuery({
    queryKey: ["access-events-catalog", activeProfile],
    queryFn: async (): Promise<{ sites: string[] }> => {
      const { data, error } = await supabase.rpc("access_events_catalog", {
        p_profile: activeProfile,
      });
      if (error) throw new Error(error.message);
      return { sites: ((data ?? {}) as { sites?: string[] }).sites ?? [] };
    },
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  const sitesLoading = sitesQuery.isLoading || catalogQuery.isLoading;
  const siteOptions = useMemo(() => {
    const all: { name: string; siteId?: string }[] =
      sitesQuery.data?.map((st) => ({ name: st.name, siteId: st.siteId })) ??
      (catalogQuery.data?.sites ?? []).map((n) => ({ name: n }));
    const names = new Set(
      filterSites(all, activeProfile)
        .map((st) => st.name)
        .filter(Boolean),
    );
    return [...names].sort((a, b) => a.localeCompare(b, lang));
  }, [sitesQuery.data, catalogQuery.data, filterSites, activeProfile, lang]);

  // "Todos" para usuário com escopo = todos os sites que ele pode ver.
  const sites = useMemo(
    () => (siteSel !== ALL ? [siteSel] : restrictByUser ? siteOptions : []),
    [siteSel, restrictByUser, siteOptions],
  );
  const noSites = restrictByUser && !sitesLoading && siteOptions.length === 0;
  const ready = Boolean(activeProfile) && !noSites && (!restrictByUser || !sitesLoading);

  // Site de cada área de acesso (ClearID). A pessoa conta no site da área da sua última
  // leitura, não no site do cadastro: quem é de um site e entrou em outro aparece neste.
  const areasQuery = useQuery({
    queryKey: ["clearid-locations-all", activeProfile],
    queryFn: fetchAllAreas,
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  const areasLoading = sitesQuery.isLoading || areasQuery.isLoading;
  const areasFailed = sitesQuery.isError || areasQuery.isError;
  const siteOfArea = useMemo(() => {
    const siteName = new Map(
      (sitesQuery.data ?? []).map((st) => [st.siteId.toLowerCase(), st.name]),
    );
    const m = new Map<string, string>();
    for (const l of areasQuery.data ?? []) {
      const site = siteName.get((l.siteId ?? "").toLowerCase());
      if (site && l.name) m.set(areaKey(l.name), site);
    }
    return m;
  }, [sitesQuery.data, areasQuery.data]);

  const listQuery = useQuery({
    queryKey: ["access-presence-now", activeProfile],
    queryFn: async () => ({
      rows: await fetchPresent(activeProfile),
      generatedAt: Date.now(),
    }),
    enabled: ready,
    refetchInterval: REFRESH_MS,
  });
  const latestQuery = useQuery({
    queryKey: ["access-events-latest", activeProfile],
    queryFn: () => fetchLatestEventAt(activeProfile),
    enabled: Boolean(activeProfile),
    refetchInterval: REFRESH_MS,
  });
  const readersQuery = useQuery({
    queryKey: ["access-readers-unclassified", activeProfile],
    queryFn: () => countUnclassifiedReaders(activeProfile),
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const rows = useMemo(() => {
    // O evento pode trazer mais de uma área ("A, B"). Área que o ClearID não conhece
    // mantém o site que veio da consulta (o da leitora ou, na falta, o do cadastro).
    const siteOf = (r: PresentRow) => {
      const area = r.last_area ?? "";
      for (const a of [area, ...area.split(",")]) {
        const site = siteOfArea.get(areaKey(a));
        if (site) return site;
      }
      return r.site_name;
    };
    const wanted = new Set(sites);
    return (listQuery.data?.rows ?? [])
      .map((r) => ({ ...r, site_name: siteOf(r) }))
      .filter((r) => wanted.size === 0 || wanted.has(r.site_name ?? ""));
  }, [listQuery.data, siteOfArea, sites]);
  const inside = useMemo(() => rows.filter((r) => r.status === "inside"), [rows]);
  const unconfirmed = useMemo(() => rows.filter((r) => r.status !== "inside"), [rows]);
  const bySite = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of inside) m.set(r.site_name ?? "", (m.get(r.site_name ?? "") ?? 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], lang));
  }, [inside, lang]);

  const latestAt = latestQuery.data ? new Date(latestQuery.data).getTime() : null;
  const dataAgeMin = latestAt == null ? null : Math.max(0, Math.round((now - latestAt) / 60_000));
  const dataStale = dataAgeMin != null && dataAgeMin > STALE_DATA_MINUTES;
  const noEvents = latestQuery.isSuccess && latestAt == null;

  /** Só a hora quando é de hoje; data e hora quando não. */
  const fmtWhen = (iso: string | number | null) => {
    if (iso == null) return "—";
    const d = new Date(iso);
    const today = new Date(now);
    const time = d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
    return d.toDateString() === today.toDateString()
      ? time
      : `${d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" })} ${time}`;
  };
  const fmtAge = (minutes: number) =>
    minutes < 60
      ? t("reportEvac.minutes", { count: minutes })
      : t("reportEvac.hoursMinutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });

  const typeOf = (r: PresentRow) =>
    r.visitor_identity_id ? t("reportEvac.visitor") : (r.worker_type ?? "");
  const placeOf = (r: PresentRow) => [r.last_door, r.last_area].filter(Boolean).join(" · ");
  const reasonOf = (r: PresentRow) =>
    r.reason === "stale"
      ? t("reportEvac.reason.stale", { hours: CONFIRM_HOURS })
      : r.reason === "seen_after_exit"
        ? t("reportEvac.reason.seenAfterExit")
        : t("reportEvac.reason.noEntry");
  const groupOf = (r: PresentRow) =>
    groupBy === "company" ? (r.company_name ?? t("reportEvac.noCompany")) : r.last_door;

  /** Linhas agrupadas (empresa ou última porta lida), grupos e pessoas em ordem alfabética. */
  const grouped = (list: PresentRow[]) => {
    const m = new Map<string, PresentRow[]>();
    for (const r of list) {
      const k = groupOf(r);
      m.set(k, [...(m.get(k) ?? []), r]);
    }
    return [...m.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], lang))
      .map(([name, items]) => ({
        name,
        items: items.sort((a, b) => (a.full_name ?? "").localeCompare(b.full_name ?? "", lang)),
      }));
  };

  const siteLabel = siteSel === ALL ? t("reportEvac.allSites") : siteSel;
  const stamp = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  };

  const exportExcel = () => {
    const sheetRows = [...inside, ...unconfirmed].map((r) => ({
      [t("reportEvac.col.status")]:
        r.status === "inside" ? t("reportEvac.inside") : t("reportEvac.unconfirmed"),
      [t("reportEvac.col.reason")]: r.status === "inside" ? "" : reasonOf(r),
      [t("reportEvac.col.site")]: r.site_name ?? "",
      [t("reportEvac.col.person")]: r.full_name ?? "",
      [t("reportEvac.col.externalId")]: r.external_id ?? "",
      [t("reportEvac.col.company")]: r.company_name ?? "",
      [t("reportEvac.col.type")]: typeOf(r),
      [t("reportEvac.col.entry")]: r.entry_at ? new Date(r.entry_at).toLocaleString(locale) : "",
      [t("reportEvac.col.entryDoor")]: r.entry_door ?? "",
      [t("reportEvac.col.lastSeen")]: new Date(r.last_at).toLocaleString(locale),
      [t("reportEvac.col.lastDoor")]: r.last_door,
      [t("reportEvac.col.lastArea")]: r.last_area ?? "",
    }));
    const ws = XLSX.utils.json_to_sheet(sheetRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Evacuacao");
    const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
    const url = URL.createObjectURL(
      new Blob([out], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `evacuacao-${stamp()}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast.success(t("reportEvac.downloaded"));
  };

  /** Lista de chamada para imprimir ou salvar em PDF, independente do layout da tela. */
  const printList = () => {
    const e = escapeHtml;
    const section = (title: string, list: PresentRow[], withReason: boolean) => {
      if (!list.length) return "";
      const head = [
        "",
        t("reportEvac.col.person"),
        t("reportEvac.col.company"),
        t("reportEvac.col.type"),
        t("reportEvac.col.site"),
        t("reportEvac.col.entry"),
        t("reportEvac.col.lastSeen"),
        ...(withReason ? [t("reportEvac.col.reason")] : []),
      ];
      const body = grouped(list)
        .map(
          (g) =>
            `<tr class="g"><td colspan="${head.length}">${e(g.name)} (${g.items.length})</td></tr>` +
            g.items
              .map(
                (r) =>
                  `<tr><td class="c"><span class="box"></span></td>` +
                  `<td>${e(r.full_name ?? "—")}${r.external_id ? `<br><small>${e(r.external_id)}</small>` : ""}</td>` +
                  `<td>${e(r.company_name ?? "")}</td><td>${e(typeOf(r))}</td><td>${e(r.site_name ?? "")}</td>` +
                  `<td>${r.entry_at ? `${e(fmtWhen(r.entry_at))}<br><small>${e(r.entry_door ?? "")}</small>` : "—"}</td>` +
                  `<td>${e(fmtWhen(r.last_at))}<br><small>${e(placeOf(r))}</small></td>` +
                  (withReason ? `<td>${e(reasonOf(r))}</td>` : "") +
                  `</tr>`,
              )
              .join(""),
        )
        .join("");
      return (
        `<h2>${e(title)} (${list.length})</h2><table><thead><tr>` +
        head.map((h) => `<th>${e(h)}</th>`).join("") +
        `</tr></thead><tbody>${body}</tbody></table>`
      );
    };
    const html =
      `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${e(t("reportEvac.title"))}</title><style>` +
      `body{font:11px/1.35 Arial,Helvetica,sans-serif;color:#000;margin:16px}h1{font-size:18px;margin:0 0 4px}` +
      `h2{font-size:14px;margin:16px 0 6px}p{margin:2px 0}.warn{border:2px solid #000;padding:6px;margin:8px 0;font-weight:bold}` +
      `.note{margin-top:14px;font-size:10px}table{width:100%;border-collapse:collapse}` +
      `th,td{border:1px solid #666;padding:3px 5px;text-align:left;vertical-align:top}th{background:#eee}` +
      `tr.g td{background:#ddd;font-weight:bold}td.c{width:18px}.box{display:inline-block;width:11px;height:11px;border:1px solid #000}` +
      `small{color:#333}thead{display:table-header-group}tr{page-break-inside:avoid}` +
      `</style></head><body>` +
      `<h1>${e(t("reportEvac.title"))} — ${e(activeProfile)}</h1>` +
      `<p>${e(t("reportEvac.col.site"))}: ${e(siteLabel)}</p>` +
      `<p>${e(t("reportEvac.generatedAt", { time: new Date(listQuery.data?.generatedAt ?? now).toLocaleString(locale) }))}</p>` +
      (latestAt != null
        ? `<p>${e(t("reportEvac.dataUntil", { time: new Date(latestAt).toLocaleString(locale) }))}</p>`
        : "") +
      (dataStale && latestAt != null && dataAgeMin != null
        ? `<p class="warn">${e(t("reportEvac.staleTitle", { age: fmtAge(dataAgeMin) }))} ${e(t("reportEvac.staleBody", { time: fmtWhen(latestAt) }))}</p>`
        : "") +
      section(t("reportEvac.inside"), inside, false) +
      section(t("reportEvac.unconfirmed"), unconfirmed, true) +
      `<p class="note">${e(t("reportEvac.limits"))}</p>` +
      `</body></html>`;

    const frame = document.createElement("iframe");
    frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
    frame.setAttribute("aria-hidden", "true");
    frame.onload = () => {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      window.setTimeout(() => frame.remove(), 60_000);
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  };

  const renderTable = (list: PresentRow[], withReason: boolean) => (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("reportEvac.col.person")}</TableHead>
            <TableHead>{t("reportEvac.col.company")}</TableHead>
            <TableHead>{t("reportEvac.col.type")}</TableHead>
            <TableHead>{t("reportEvac.col.site")}</TableHead>
            <TableHead>{t("reportEvac.col.entry")}</TableHead>
            <TableHead>{t("reportEvac.col.lastSeen")}</TableHead>
            {withReason && <TableHead>{t("reportEvac.col.reason")}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {grouped(list).flatMap((g) => [
            <TableRow key={`g:${g.name}`} className="bg-muted/60 hover:bg-muted/60">
              <TableCell colSpan={withReason ? 7 : 6} className="py-1.5 text-sm font-semibold">
                {g.name}{" "}
                <span className="font-normal text-muted-foreground">({g.items.length})</span>
              </TableCell>
            </TableRow>,
            ...g.items.map((r) => (
              <TableRow key={`${g.name}:${r.person_key}:${r.site_name ?? ""}`}>
                <TableCell>
                  <div className="font-medium">{r.full_name ?? "—"}</div>
                  {r.external_id && (
                    <div className="text-xs text-muted-foreground">{r.external_id}</div>
                  )}
                </TableCell>
                <TableCell>{r.company_name ?? "—"}</TableCell>
                <TableCell>{typeOf(r) || "—"}</TableCell>
                <TableCell>{r.site_name ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap">
                  {r.entry_at ? (
                    <>
                      <div className="tabular-nums">{fmtWhen(r.entry_at)}</div>
                      <div className="text-xs text-muted-foreground">{r.entry_door}</div>
                    </>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell>
                  <div className="tabular-nums">{fmtWhen(r.last_at)}</div>
                  <div className="text-xs text-muted-foreground">{placeOf(r)}</div>
                </TableCell>
                {withReason && <TableCell className="text-sm">{reasonOf(r)}</TableCell>}
              </TableRow>
            )),
          ])}
        </TableBody>
      </Table>
    </div>
  );

  const loading = listQuery.isLoading || areasLoading || (restrictByUser && sitesLoading);
  const hasData = listQuery.isSuccess;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t("reportEvac.title")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("reportEvac.subtitle")}</p>
      </div>

      {dataStale && latestAt != null && dataAgeMin != null && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t("reportEvac.staleTitle", { age: fmtAge(dataAgeMin) })}</AlertTitle>
          <AlertDescription>
            {t("reportEvac.staleBody", { time: fmtWhen(latestAt) })}
          </AlertDescription>
        </Alert>
      )}
      {noEvents && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{t("reportEvac.noEvents")}</AlertDescription>
        </Alert>
      )}
      {areasFailed && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{t("reportEvac.areasUnavailable")}</AlertDescription>
        </Alert>
      )}
      {(readersQuery.data ?? 0) > 0 && (
        <Alert className="border-amber-500/50 text-amber-800 dark:text-amber-300 [&>svg]:text-amber-600">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {t("reportEvac.unclassified", { count: readersQuery.data ?? 0, hours: WINDOW_HOURS })}{" "}
            <Link to="/leitoras" className="font-medium underline underline-offset-2">
              {t("reportEvac.unclassifiedLink")}
            </Link>
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardContent className="flex flex-col gap-4 pt-6 md:flex-row md:items-end md:justify-between">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="ev-site">{t("reportEvac.col.site")}</Label>
              <Select value={siteSel} onValueChange={setSiteSel} disabled={sitesLoading}>
                <SelectTrigger id="ev-site" className="w-full sm:w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t("reportEvac.allSites")}</SelectItem>
                  {siteOptions.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ev-group">{t("reportEvac.groupBy")}</Label>
              <Select value={groupBy} onValueChange={(v) => setGroupBy(v as GroupBy)}>
                <SelectTrigger id="ev-group" className="w-full sm:w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="company">{t("reportEvac.col.company")}</SelectItem>
                  <SelectItem value="door">{t("reportEvac.col.lastDoor")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                void listQuery.refetch();
                void latestQuery.refetch();
              }}
              disabled={!ready || listQuery.isFetching}
            >
              <RefreshCw className={cn("mr-2 h-4 w-4", listQuery.isFetching && "animate-spin")} />
              {t("reportEvac.refresh")}
            </Button>
            <Button variant="outline" onClick={printList} disabled={!hasData}>
              <Printer className="mr-2 h-4 w-4" />
              {t("reportEvac.print")}
            </Button>
            <Button variant="outline" onClick={exportExcel} disabled={!hasData}>
              <FileSpreadsheet className="mr-2 h-4 w-4" />
              Excel
            </Button>
          </div>
        </CardContent>
      </Card>

      {noSites ? (
        <p className="text-sm text-muted-foreground">{t("reportEvac.noSites")}</p>
      ) : listQuery.isError ? (
        <p className="flex items-center gap-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4" />
          {t("reportEvac.failed", { error: (listQuery.error as Error).message })}
        </p>
      ) : loading ? (
        <div className="space-y-2">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Card>
              <CardContent className="pt-6">
                <div className="text-sm text-muted-foreground">{t("reportEvac.inside")}</div>
                <div className="text-5xl font-semibold tabular-nums">
                  {inside.length.toLocaleString(locale)}
                </div>
                {bySite.length > 1 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {bySite.map(([name, n]) => (
                      <Badge key={name} variant="secondary">
                        {name || "—"}: {n.toLocaleString(locale)}
                      </Badge>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6">
                <div className="text-sm text-muted-foreground">{t("reportEvac.unconfirmed")}</div>
                <div className="text-5xl font-semibold tabular-nums">
                  {unconfirmed.length.toLocaleString(locale)}
                </div>
                <p className="mt-3 text-xs text-muted-foreground">
                  {t("reportEvac.unconfirmedHint")}
                </p>
              </CardContent>
            </Card>
          </div>
          <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-4 w-4" />
              {t("reportEvac.generatedAt", {
                time: fmtWhen(listQuery.data?.generatedAt ?? now),
              })}
            </span>
            {latestAt != null && (
              <span>{t("reportEvac.dataUntil", { time: fmtWhen(latestAt) })}</span>
            )}
            <span>{t("reportEvac.window", { hours: WINDOW_HOURS })}</span>
          </p>

          <Card>
            <CardContent className="pt-6">
              <PresenceGateScene
                people={inside.length}
                siteName={siteSel !== ALL ? siteSel : null}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {t("reportEvac.inside")} ({inside.length.toLocaleString(locale)})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {inside.length ? (
                renderTable(inside, false)
              ) : (
                <p className="text-sm text-muted-foreground">{t("reportEvac.empty")}</p>
              )}
            </CardContent>
          </Card>

          {unconfirmed.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  {t("reportEvac.unconfirmed")} ({unconfirmed.length.toLocaleString(locale)})
                </CardTitle>
              </CardHeader>
              <CardContent>{renderTable(unconfirmed, true)}</CardContent>
            </Card>
          )}

          <p className="text-xs text-muted-foreground">{t("reportEvac.limits")}</p>
        </>
      )}
    </div>
  );
}
