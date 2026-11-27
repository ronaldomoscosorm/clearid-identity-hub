import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft, ChevronRight, Download, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { argusApi, useActiveProfile } from "@/lib/argus-client";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { useT } from "@/lib/i18n";
import { normalizeForSearch } from "@/lib/text-search";
import { cn } from "@/lib/utils";
import { useUserScope } from "@/lib/user-scope";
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

interface PresenceFilters {
  /** Sites a consultar; vazio = todos. */
  sites: string[];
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

function PresenceReportPage() {
  const { t, lang } = useT();
  const activeProfile = useActiveProfile();
  // Mesma regra do topbar: usuário real só vê os sites com grant para o cliente ativo.
  const { filterSites, restrictByUser } = useUserScope();

  // ----- filtros -----
  const [siteSel, setSiteSel] = useState<string>(ALL);
  const [name, setName] = useState("");
  const [externalId, setExternalId] = useState("");
  const [from, setFrom] = useState(() => toYmd(new Date(Date.now() - 24 * 60 * 60 * 1000)));
  const [to, setTo] = useState(() => toYmd(new Date()));
  const [dayStart, setDayStart] = useState("00:00");

  // ----- execução -----
  const [running, setRunning] = useState(false);
  const [filters, setFilters] = useState<PresenceFilters | null>(null);
  const [result, setResult] = useState<PresenceResult | null>(null);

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

  useEffect(() => {
    setSiteSel(ALL);
    setResult(null);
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
    return new Date(y, m - 1, d).toLocaleDateString(lang);
  };
  /** Só a hora quando o registro é do próprio dia; data e hora quando o turno virou o dia. */
  const fmtMoment = (iso: string, workDate: string) => {
    const d = new Date(iso);
    return toYmd(d) === workDate ? d.toLocaleTimeString(lang) : d.toLocaleString(lang);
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
      [t("reportPresence.col.identityId")]: r.identity_id ?? "",
      [t("reportPresence.col.firstEntry")]: r.first_entry_at
        ? new Date(r.first_entry_at).toLocaleString(lang)
        : unknown,
      [t("reportPresence.col.lastExit")]: r.last_exit_at
        ? new Date(r.last_exit_at).toLocaleString(lang)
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
      setResult(r);
      if (r.total === 0) toast.info(t("reportPresence.empty"));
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

          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="pr-from">{t("reportPresence.from")}</Label>
              <Input
                id="pr-from"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                disabled={running}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pr-to">{t("reportPresence.to")}</Label>
              <Input
                id="pr-to"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                disabled={running}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pr-day-start">{t("reportPresence.dayStart")}</Label>
              <Input
                id="pr-day-start"
                type="time"
                value={dayStart}
                onChange={(e) => setDayStart(e.target.value)}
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

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={search} disabled={running}>
              {running ? (
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Search className="mr-2 h-4 w-4" />
              )}
              {running ? t("reportPresence.searching") : t("reportPresence.search")}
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
