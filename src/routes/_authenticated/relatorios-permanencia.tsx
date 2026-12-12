import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Building2,
  ChevronLeft,
  ChevronRight,
  Download,
  Loader2,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { argusApi, useActiveProfile } from "@/lib/argus-client";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { dateLocale, useT } from "@/lib/i18n";
import { normalizeForSearch } from "@/lib/text-search";
import { cn } from "@/lib/utils";
import { useUserScope } from "@/lib/user-scope";
import { useAreaSitesSync } from "@/lib/access-area-sites";
import { CheckList } from "@/components/CheckList";
import { DatePickerField } from "@/components/DatePickerField";
import { TimeField } from "@/components/TimeField";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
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

export const Route = createFileRoute("/_authenticated/relatorios-permanencia")({
  head: () => ({ meta: [{ title: "Relatório de permanência — Argus ClearID" }] }),
  component: PresenceReportPage,
});

type PresenceRow = Database["public"]["Functions"]["access_presence_daily"]["Returns"][number];
type SummaryRow =
  Database["public"]["Functions"]["access_presence_company_summary"]["Returns"][number];

interface PresenceFilters {
  /** Sites a consultar; vazio = todos. */
  sites: string[];
  /** Empresas (nome) a consultar; vazio = todas. */
  companies: string[];
  name?: string;
  externalId?: string;
  /** Dias (yyyy-mm-dd), inclusivos. */
  from: string;
  to: string;
  /** Hora em que o dia começa (HH:mm). */
  dayStart: string;
  timeZone: string;
}

interface PresenceResult {
  items: PresenceRow[];
  page: number;
  pageSize: number;
  total: number;
  from: string;
  to: string;
}

interface SummaryResult {
  items: SummaryRow[];
  from: string;
  to: string;
}

/** Valor do item "Todos" no dropdown (o Select não aceita valor vazio). */
const ALL = "__all__";

const PAGE_SIZE = 50;
/** Linhas pedidas por requisição na exportação (o servidor pode devolver menos). */
const EXPORT_BATCH = 5_000;

const pad = (n: number) => String(n).padStart(2, "0");

/** Dia local no formato de <input type="date"> e de `work_date` (yyyy-mm-dd). */
function toYmd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Escapa curingas do ILIKE no trecho digitado pelo usuário. */
function likeTerm(s: string): string {
  return `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Horas decimais → h:mm (ex.: 9.5 → "9:30"). */
function fmtHours(hours: number | null): string {
  if (hours == null) return "—";
  const minutes = Math.round(hours * 60);
  return `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`;
}

function buildQuery(profile: string, f: PresenceFilters) {
  let q = supabase.rpc(
    "access_presence_daily",
    {
      p_profile: profile,
      p_from: f.from,
      p_to: f.to,
      p_time_zone: f.timeZone,
      p_day_start: f.dayStart,
    },
    { count: "exact" },
  );
  if (f.sites.length) q = q.in("site_name", f.sites);
  if (f.companies.length) q = q.in("company_name", f.companies);
  if (f.name) q = q.ilike("full_name_search", likeTerm(normalizeForSearch(f.name)));
  if (f.externalId) q = q.ilike("external_id", likeTerm(f.externalId));
  return q.order("work_date").order("site_name").order("full_name").order("person_key");
}

async function searchPresence(
  profile: string,
  f: PresenceFilters,
  page: number,
  pageSize: number,
): Promise<PresenceResult> {
  const start = (page - 1) * pageSize;
  const { data, error, count } = await buildQuery(profile, f).range(start, start + pageSize - 1);
  if (error) throw new Error(error.message);
  return { items: data ?? [], page, pageSize, total: count ?? 0, from: f.from, to: f.to };
}

/** Lê todas as linhas do filtro, sem teto, em lotes a partir da última linha lida. */
async function fetchAllPresence(
  profile: string,
  f: PresenceFilters,
  onProgress: (done: number, total: number) => void,
): Promise<PresenceRow[]> {
  const all: PresenceRow[] = [];
  for (;;) {
    const { data, error, count } = await buildQuery(profile, f).range(
      all.length,
      all.length + EXPORT_BATCH - 1,
    );
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    all.push(...data);
    const total = Math.max(count ?? 0, all.length);
    onProgress(all.length, total);
    if (all.length >= total) break;
  }
  return all;
}

/** Resumo por empresa do filtro inteiro (uma linha por empresa com permanência no período). */
async function fetchSummary(profile: string, f: PresenceFilters): Promise<SummaryRow[]> {
  const all: SummaryRow[] = [];
  for (;;) {
    const { data, error, count } = await supabase
      .rpc(
        "access_presence_company_summary",
        {
          p_profile: profile,
          p_from: f.from,
          p_to: f.to,
          p_sites: f.sites,
          p_companies: f.companies,
          p_name_like: f.name ? likeTerm(normalizeForSearch(f.name)) : undefined,
          p_external_like: f.externalId ? likeTerm(f.externalId) : undefined,
          p_time_zone: f.timeZone,
          p_day_start: f.dayStart,
        },
        { count: "exact" },
      )
      .range(all.length, all.length + EXPORT_BATCH - 1);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    all.push(...data);
    if (all.length >= (count ?? 0)) break;
  }
  return all;
}

/** Soma de horas ignorando os nulos; null quando nenhuma linha tem valor. */
function sumHours(values: (number | null)[]): number | null {
  const known = values.filter((v): v is number => v != null);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

function PresenceReportPage() {
  const { t, lang } = useT();
  const locale = dateLocale(lang);
  const activeProfile = useActiveProfile();
  // Mesma regra do topbar: usuário real só vê os sites com grant para o cliente ativo.
  const { filterSites, restrictByUser } = useUserScope();

  // ----- filtros -----
  const [siteSel, setSiteSel] = useState<string>(ALL);
  const [companySel, setCompanySel] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");
  const [externalId, setExternalId] = useState("");
  const [from, setFrom] = useState(() => toYmd(new Date(Date.now() - 24 * 60 * 60 * 1000)));
  const [to, setTo] = useState(() => toYmd(new Date()));
  const [dayStart, setDayStart] = useState("00:00");

  // ----- execução -----
  const [running, setRunning] = useState(false);
  // O site de cada acesso é o da área (regra do banco, relação vinda do ClearID).
  const areaSync = useAreaSitesSync(activeProfile);
  const [filters, setFilters] = useState<PresenceFilters | null>(null);
  const [result, setResult] = useState<PresenceResult | null>(null);
  const [summary, setSummary] = useState<SummaryResult | null>(null);

  // Sites: os do ClearID; se o ClearID falhar, os que aparecem nos eventos do cliente.
  const sitesQuery = useQuery({
    queryKey: ["clearid-sites", activeProfile],
    queryFn: () => argusApi.listSites(),
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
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

  const siteOptions = useMemo(() => {
    const sites: { name: string; siteId?: string }[] =
      sitesQuery.data?.map((st) => ({ name: st.name, siteId: st.siteId })) ??
      (catalogQuery.data?.sites ?? []).map((n) => ({ name: n }));
    const names = new Set(
      filterSites(sites, activeProfile)
        .map((st) => st.name)
        .filter(Boolean),
    );
    return [...names].sort((a, b) => a.localeCompare(b, lang));
  }, [sitesQuery.data, catalogQuery.data, filterSites, activeProfile, lang]);
  const sitesLoading = sitesQuery.isLoading || catalogQuery.isLoading;

  // Empresas cadastradas no cliente: a do relatório é a vinculada à pessoa no cadastro.
  const companiesQuery = useQuery({
    queryKey: ["report-companies", activeProfile],
    queryFn: async () => {
      // Empresas cadastradas + empresas do ClearID dos colaboradores com eventos.
      const { data, error } = await supabase.rpc("access_report_companies", {
        p_profile: activeProfile,
      });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  const companyOptions = useMemo(
    () =>
      [...new Set((companiesQuery.data ?? []).map((c) => c.name).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, lang))
        .map((n) => ({ value: n, label: n })),
    [companiesQuery.data, lang],
  );

  useEffect(() => {
    setSiteSel(ALL);
    setCompanySel(new Set());
    setResult(null);
    setSummary(null);
    setFilters(null);
  }, [activeProfile]);

  const buildFilters = (): PresenceFilters | null => {
    if (!from || !to || from > to) {
      toast.error(t("reportPresence.invalidPeriod"));
      return null;
    }
    if (restrictByUser && siteOptions.length === 0) {
      toast.error(t("reportPresence.noSites"));
      return null;
    }
    return {
      // "Todos" para usuário com escopo = todos os sites que ele pode ver.
      sites: siteSel !== ALL ? [siteSel] : restrictByUser ? siteOptions : [],
      companies: [...companySel],
      name: name.trim() || undefined,
      externalId: externalId.trim() || undefined,
      from,
      to,
      dayStart: dayStart || "00:00",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  };

  const fmtDay = (ymd: string) => {
    const [y, m, d] = ymd.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString(locale);
  };
  /** Só a hora quando o registro é do próprio dia; data e hora quando o turno virou o dia. */
  const fmtMoment = (iso: string, workDate: string) => {
    const d = new Date(iso);
    return toYmd(d) === workDate ? d.toLocaleTimeString(locale) : d.toLocaleString(locale);
  };

  const saveBlob = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const exportRows = async (f: PresenceFilters, format: "csv" | "xlsx") => {
    const progress = toast.loading(t("reportPresence.exporting", { done: 0, total: "…" }));
    let rows: PresenceRow[];
    try {
      rows = await fetchAllPresence(activeProfile, f, (done, total) =>
        toast.loading(
          t("reportPresence.exporting", {
            done: done.toLocaleString(lang),
            total: total.toLocaleString(lang),
          }),
          { id: progress },
        ),
      );
    } finally {
      toast.dismiss(progress);
    }
    const unknown = t("reportPresence.unknown");
    const sheetRows = rows.map((r) => ({
      [t("reportPresence.col.date")]: fmtDay(r.work_date),
      [t("reportPresence.col.site")]: r.site_name ?? "",
      [t("reportPresence.col.person")]: r.full_name ?? "",
      [t("reportPresence.col.externalId")]: r.external_id ?? "",
      [t("reportPresence.col.company")]: r.company_name ?? "",
      [t("reportPresence.col.workerType")]: r.worker_type ?? "",
      [t("reportPresence.col.identityId")]: r.identity_id ?? "",
      [t("reportPresence.col.firstEntry")]: r.first_entry_at
        ? new Date(r.first_entry_at).toLocaleString(locale)
        : unknown,
      [t("reportPresence.col.lastExit")]: r.last_exit_at
        ? new Date(r.last_exit_at).toLocaleString(locale)
        : unknown,
      [t("reportPresence.col.totalHours")]: r.total_hours ?? "",
      [t("reportPresence.col.effectiveHours")]: r.effective_hours ?? "",
      [t("reportPresence.col.entries")]: r.entries,
      [t("reportPresence.col.exits")]: r.exits,
    }));
    const ws = XLSX.utils.json_to_sheet(sheetRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Permanencia");
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === "csv") {
      const csv = XLSX.utils.sheet_to_csv(ws, { FS: ";" });
      saveBlob(
        new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }),
        `permanencia-${stamp}.csv`,
      );
    } else {
      const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
      saveBlob(
        new Blob([out], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        `permanencia-${stamp}.xlsx`,
      );
    }
    toast.success(t("reportPresence.downloaded"));
  };

  const summaryTotals = useMemo(() => {
    const items = summary?.items ?? [];
    return {
      people: items.reduce((n, r) => n + r.people, 0),
      total: sumHours(items.map((r) => r.total_hours)),
      effective: sumHours(items.map((r) => r.effective_hours)),
    };
  }, [summary]);

  const exportSummary = (format: "csv" | "xlsx") => {
    if (!summary) return;
    const header = [
      t("reportPresence.col.company"),
      t("reportPresence.col.people"),
      t("reportPresence.col.total"),
      t("reportPresence.col.effective"),
    ];
    const lines: [string, number, number | null, number | null][] = [
      ...summary.items.map(
        (r) =>
          [
            r.company_name ?? t("reportPresence.noCompany"),
            r.people,
            r.total_hours,
            r.effective_hours,
          ] as [string, number, number | null, number | null],
      ),
      [
        t("reportPresence.totalRow"),
        summaryTotals.people,
        summaryTotals.total,
        summaryTotals.effective,
      ],
    ];
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === "csv") {
      const text = (h: number | null) => (h == null ? "" : fmtHours(h));
      const ws = XLSX.utils.aoa_to_sheet([
        header,
        ...lines.map(([c, n, a, b]) => [c, n, text(a), text(b)]),
      ]);
      saveBlob(
        new Blob(["\uFEFF", XLSX.utils.sheet_to_csv(ws, { FS: ";" })], {
          type: "text/csv;charset=utf-8",
        }),
        `permanencia-empresas-${stamp}.csv`,
      );
    } else {
      // Duração do Excel (fração de dia) com formato [h]:mm: mostra h:mm e soma certo.
      // Arredonda ao minuto como a tela (o Excel trunca) e soma uma folga mínima contra
      // erro de ponto flutuante.
      const duration = (h: number | null) =>
        h == null ? null : { t: "n", v: (Math.round(h * 60) + 1e-6) / 1440, z: "[h]:mm" };
      const ws = XLSX.utils.aoa_to_sheet([
        header,
        ...lines.map(([c, n, a, b]) => [c, n, duration(a), duration(b)]),
      ]);
      ws["!cols"] = [{ wch: 48 }, { wch: 20 }, { wch: 20 }, { wch: 22 }];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Empresas");
      const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
      saveBlob(
        new Blob([out], {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
        `permanencia-empresas-${stamp}.xlsx`,
      );
    }
    toast.success(t("reportPresence.downloaded"));
  };

  const run = async (action: () => Promise<void>) => {
    setRunning(true);
    try {
      await action();
    } catch (e) {
      toast.error(t("reportPresence.failed", { error: (e as Error).message }));
    } finally {
      setRunning(false);
    }
  };

  const search = () => {
    const f = buildFilters();
    if (!f) return;
    void run(async () => {
      setFilters(f);
      const r = await searchPresence(activeProfile, f, 1, PAGE_SIZE);
      setSummary(null);
      setResult(r);
      if (r.total === 0) toast.info(t("reportPresence.empty"));
    });
  };

  const summarize = () => {
    const f = buildFilters();
    if (!f) return;
    void run(async () => {
      const items = await fetchSummary(activeProfile, f);
      setResult(null);
      setSummary({ items, from: f.from, to: f.to });
      if (items.length === 0) toast.info(t("reportPresence.empty"));
    });
  };

  const exportCurrent = (format: "csv" | "xlsx") => {
    if (!filters) return;
    void run(() => exportRows(filters, format));
  };

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.pageSize)) : 1;
  const goToPage = (p: number) => {
    if (!filters || !result) return;
    const next = Math.min(Math.max(1, p), totalPages);
    if (next === result.page) return;
    void run(async () => {
      setResult(await searchPresence(activeProfile, filters, next, PAGE_SIZE));
    });
  };

  const unknownBadge = <Badge variant="outline">{t("reportPresence.unknown")}</Badge>;

  return (
    <div className={cn("space-y-6", running && "cursor-wait")} aria-busy={running}>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t("reportPresence.title")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("reportPresence.subtitle")}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("reportPresence.filters")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="pr-site">{t("reportPresence.site")}</Label>
              <Select value={siteSel} onValueChange={setSiteSel} disabled={running || sitesLoading}>
                <SelectTrigger id="pr-site">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t("reportPresence.all")}</SelectItem>
                  {siteOptions.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="pr-name">{t("reportPresence.person")}</Label>
              <Input
                id="pr-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("reportPresence.personHint")}
                disabled={running}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pr-external-id">{t("reportPresence.externalId")}</Label>
              <Input
                id="pr-external-id"
                value={externalId}
                onChange={(e) => setExternalId(e.target.value)}
                placeholder={t("reportPresence.externalIdHint")}
                disabled={running}
              />
            </div>
          </div>

          <div className="md:w-1/2">
            <CheckList
              label={t("reportPresence.companies")}
              searchPlaceholder={t("reportPresence.searchCompanies")}
              noMatchLabel={t("reportPresence.noMatch")}
              options={companyOptions}
              selected={companySel}
              onChange={setCompanySel}
              allLabel={t("reportPresence.allCompanies")}
              selectedLabel={(n) => t("reportPresence.selected", { count: n })}
              loading={companiesQuery.isLoading}
            />
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="pr-from">{t("reportPresence.from")}</Label>
              <DatePickerField
                id="pr-from"
                value={from}
                onChange={setFrom}
                disabled={running}
                trackExpiration={false}
                clearable={false}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pr-to">{t("reportPresence.to")}</Label>
              <DatePickerField
                id="pr-to"
                value={to}
                onChange={setTo}
                disabled={running}
                trackExpiration={false}
                clearable={false}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pr-day-start">{t("reportPresence.dayStart")}</Label>
              <TimeField
                id="pr-day-start"
                value={dayStart}
                onChange={setDayStart}
                disabled={running}
              />
              <p className="text-xs text-muted-foreground">{t("reportPresence.dayStartHint")}</p>
            </div>
          </div>

          {sitesQuery.isError && !sitesLoading && (
            <p className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-4 w-4" />
              {t("reportPresence.sitesFallback")}
            </p>
          )}
          {areaSync.failed && (
            <p className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {t("reports.areaSitesFailed")}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={search} disabled={running || !areaSync.settled}>
              {running ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Search className="mr-2 h-4 w-4" />
              )}
              {running ? t("reportPresence.searching") : t("reportPresence.search")}
            </Button>
            <Button variant="outline" onClick={summarize} disabled={running || !areaSync.settled}>
              <Building2 className="mr-2 h-4 w-4" />
              {t("reportPresence.summary")}
            </Button>
            <span className="text-xs text-muted-foreground">{t("reportPresence.periodHint")}</span>
          </div>
        </CardContent>
      </Card>

      {running && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-50 flex cursor-wait flex-col items-center justify-center gap-3 bg-background/70 backdrop-blur-sm"
        >
          <Loader2 className="h-10 w-10 animate-spin text-primary" />
          <p className="text-sm font-medium text-foreground">{t("reportPresence.searching")}</p>
        </div>
      )}

      {summary && (
        <Card>
          <CardHeader className="gap-3 sm:flex sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
            <div>
              <CardTitle className="text-base">{t("reportPresence.summary")}</CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("reportPresence.summaryRows", { count: summary.items.length })} ·{" "}
                {fmtDay(summary.from)} → {fmtDay(summary.to)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => exportSummary("csv")}
                disabled={running || summary.items.length === 0}
              >
                <Download className="mr-1 h-4 w-4" />
                CSV
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => exportSummary("xlsx")}
                disabled={running || summary.items.length === 0}
              >
                <Download className="mr-1 h-4 w-4" />
                Excel
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {summary.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("reportPresence.empty")}</p>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("reportPresence.col.company")}</TableHead>
                      <TableHead className="text-right">{t("reportPresence.col.people")}</TableHead>
                      <TableHead className="text-right">{t("reportPresence.col.total")}</TableHead>
                      <TableHead className="text-right">
                        {t("reportPresence.col.effective")}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {summary.items.map((r) => (
                      <TableRow key={r.company_name ?? ""}>
                        <TableCell>
                          {r.company_name ?? (
                            <span className="text-muted-foreground">
                              {t("reportPresence.noCompany")}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {r.people.toLocaleString(lang)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right tabular-nums">
                          {fmtHours(r.total_hours)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right tabular-nums">
                          {fmtHours(r.effective_hours)}
                        </TableCell>
                      </TableRow>
                    ))}
                    <TableRow className="font-semibold">
                      <TableCell>{t("reportPresence.totalRow")}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {summaryTotals.people.toLocaleString(lang)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">
                        {fmtHours(summaryTotals.total)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right tabular-nums">
                        {fmtHours(summaryTotals.effective)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {result && (
        <Card>
          <CardHeader className="gap-3 sm:flex sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
            <div>
              <CardTitle className="text-base">{t("reportPresence.resultTitle")}</CardTitle>
              <p className="mt-1 text-sm text-muted-foreground">
                {t("reportPresence.rows", { count: result.total })} · {fmtDay(result.from)} →{" "}
                {fmtDay(result.to)}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => exportCurrent("csv")}
                disabled={running || result.total === 0}
              >
                <Download className="mr-1 h-4 w-4" />
                CSV
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => exportCurrent("xlsx")}
                disabled={running || result.total === 0}
              >
                <Download className="mr-1 h-4 w-4" />
                Excel
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {result.total === 0 ? (
              <p className="text-sm text-muted-foreground">{t("reportPresence.empty")}</p>
            ) : (
              <>
                <div className="overflow-x-auto rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t("reportPresence.col.date")}</TableHead>
                        <TableHead>{t("reportPresence.col.site")}</TableHead>
                        <TableHead>{t("reportPresence.col.person")}</TableHead>
                        <TableHead>{t("reportPresence.col.externalId")}</TableHead>
                        <TableHead>{t("reportPresence.col.company")}</TableHead>
                        <TableHead>{t("reportPresence.col.workerType")}</TableHead>
                        <TableHead>{t("reportPresence.col.firstEntry")}</TableHead>
                        <TableHead>{t("reportPresence.col.lastExit")}</TableHead>
                        <TableHead className="text-right">
                          {t("reportPresence.col.total")}
                        </TableHead>
                        <TableHead className="text-right">
                          {t("reportPresence.col.effective")}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {result.items.map((r) => {
                        const unpaired = r.unpaired_entries + r.unpaired_exits > 0;
                        return (
                          <TableRow key={`${r.work_date}|${r.site_name ?? ""}|${r.person_key}`}>
                            <TableCell className="whitespace-nowrap">
                              {fmtDay(r.work_date)}
                            </TableCell>
                            <TableCell>{r.site_name ?? "—"}</TableCell>
                            <TableCell>{r.full_name ?? "—"}</TableCell>
                            <TableCell className="font-mono text-xs">
                              {r.external_id ?? "—"}
                            </TableCell>
                            <TableCell>{r.company_name ?? "—"}</TableCell>
                            <TableCell>{r.worker_type ?? "—"}</TableCell>
                            <TableCell className="whitespace-nowrap">
                              {r.first_entry_at
                                ? fmtMoment(r.first_entry_at, r.work_date)
                                : unknownBadge}
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              {r.last_exit_at
                                ? fmtMoment(r.last_exit_at, r.work_date)
                                : unknownBadge}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-right tabular-nums">
                              {fmtHours(r.total_hours)}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-right tabular-nums">
                              <span className="inline-flex items-center justify-end gap-1">
                                {unpaired && (
                                  <span
                                    title={t("reportPresence.unpaired", {
                                      entries: r.unpaired_entries,
                                      exits: r.unpaired_exits,
                                    })}
                                  >
                                    <AlertTriangle
                                      className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400"
                                      aria-label={t("reportPresence.unpaired", {
                                        entries: r.unpaired_entries,
                                        exits: r.unpaired_exits,
                                      })}
                                    />
                                  </span>
                                )}
                                {fmtHours(r.effective_hours)}
                              </span>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted-foreground">
                    {t("reportPresence.page", { page: result.page, total: totalPages })}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => goToPage(result.page - 1)}
                      disabled={result.page <= 1}
                    >
                      <ChevronLeft className="h-4 w-4" />
                      {t("reportPresence.prev")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => goToPage(result.page + 1)}
                      disabled={result.page >= totalPages}
                    >
                      {t("reportPresence.next")}
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
