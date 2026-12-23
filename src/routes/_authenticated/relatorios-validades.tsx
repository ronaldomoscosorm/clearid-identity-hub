import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft, ChevronRight, FileSpreadsheet } from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";
import { argusApi, useActiveProfile, useDefaultSiteId } from "@/lib/argus-client";
import { supabase } from "@/integrations/supabase/client";
import { pickLang } from "@/lib/custom-fields";
import {
  daysUntil,
  fetchCompanyValidities,
  fetchPersonValidities,
  formatCnpj,
  formatPersonDocument,
  resolvePeople,
  validityWindow,
  type FieldLabel,
} from "@/lib/expiring-validities";
import { dateLocale, useT } from "@/lib/i18n";
import { useUserScope } from "@/lib/user-scope";
import { CheckList } from "@/components/CheckList";
import { SearchIcon } from "@/components/Searching";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const Route = createFileRoute("/_authenticated/relatorios-validades")({
  head: () => ({ meta: [{ title: "Validades a vencer — Argus ClearID" }] }),
  component: ExpiringValiditiesPage,
});

const DEFAULT_DAYS = 7;
const MAX_DAYS = 365;
const PAGE_SIZE = 50;

interface Applied {
  profile: string;
  from: string;
  to: string;
  companies: string[];
}

interface Column {
  label: string;
  width: number;
  kind?: "date" | "number" | "code";
}
type Row = { id: string; cells: (string | number)[] };

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

function ExpiringValiditiesPage() {
  const { t, lang } = useT();
  const locale = dateLocale(lang);
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfile();
  const headerSiteId = useDefaultSiteId();
  const { filterSites, restrictByUser } = useUserScope();

  const [daysText, setDaysText] = useState(String(DEFAULT_DAYS));
  const [companySel, setCompanySel] = useState<Set<string>>(new Set());
  const [siteSel, setSiteSel] = useState<Set<string>>(new Set());
  // Começa pelo site do topo; trocar o cliente ou o site do topo refaz a seleção.
  useEffect(() => {
    setSiteSel(headerSiteId ? new Set([norm(headerSiteId)]) : new Set());
  }, [headerSiteId, activeProfile]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const days = /^\d+$/.test(daysText.trim()) ? Number(daysText) : 0;
  const daysValid = days >= 1 && days <= MAX_DAYS;

  const companiesQuery = useQuery({
    queryKey: ["companies-names", activeProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("id, name")
        .eq("profile", activeProfile)
        .order("name", { ascending: true });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    staleTime: 5 * 60 * 1000,
  });
  const companyOptions = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const c of companiesQuery.data ?? [])
      if (!byKey.has(norm(c.name))) byKey.set(norm(c.name), c.name);
    return [...byKey].map(([value, label]) => ({ value, label }));
  }, [companiesQuery.data]);

  const sitesQuery = useQuery({
    queryKey: ["clearid-sites", activeProfile],
    queryFn: () => argusApi.listSites(),
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  const allowedSites = useMemo(
    () => filterSites(sitesQuery.data ?? [], activeProfile),
    [filterSites, sitesQuery.data, activeProfile],
  );
  const siteNames = useMemo(
    () => new Map((sitesQuery.data ?? []).map((s) => [norm(s.siteId), s.name])),
    [sitesQuery.data],
  );
  const siteOptions = useMemo(
    () =>
      allowedSites
        .slice()
        .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", lang))
        .map((s) => ({ value: norm(s.siteId), label: s.name ?? s.siteId })),
    [allowedSites, lang],
  );
  // Sites marcados (limitados aos liberados para o usuário com escopo); nenhum marcado =
  // todos os liberados. `null` = sem restrição.
  const visibleSiteIds = useMemo(() => {
    const allowed = restrictByUser ? new Set(allowedSites.map((s) => norm(s.siteId))) : null;
    if (!siteSel.size) return allowed;
    const picked = allowed ? [...siteSel].filter((id) => allowed.has(id)) : [...siteSel];
    return picked.length ? new Set(picked) : allowed;
  }, [restrictByUser, allowedSites, siteSel]);

  // Mutation, e não query: a pesquisa só roda no clique. Como query, ela seria refeita (até
  // milhares de chamadas) a cada foco da janela ou renovação da sessão do Supabase.
  const abortRef = useRef<AbortController | null>(null);
  const reportRun = useMutation({
    mutationFn: async ({ profile, from, to, companies }: Applied) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const { signal } = controller;
      setProgress(null);
      const wanted = new Set(companies);
      const matches = (name: string | null) => wanted.size === 0 || wanted.has(norm(name));
      const [allCompanies, allPeople] = await Promise.all([
        fetchCompanyValidities(profile, from, to),
        fetchPersonValidities(profile, from, to),
      ]);
      const people = allPeople.filter((p) => matches(p.company));
      const resolved = await resolvePeople({
        queryClient,
        profile,
        identityIds: people.map((p) => p.identityId),
        signal,
        onProgress: (done, total) => {
          if (!signal.aborted) setProgress({ done, total });
        },
      });
      return {
        companies: allCompanies.filter((c) => matches(c.company)),
        people,
        info: resolved.people,
        unresolved: resolved.unresolved,
      };
    },
  });
  const report = reportRun.data;
  const applied = reportRun.variables;
  const { reset } = reportRun;

  // Trocar de cliente ou sair da tela interrompe a pesquisa em andamento.
  useEffect(() => {
    setCompanySel(new Set());
    reset();
    return () => abortRef.current?.abort();
  }, [activeProfile, reset]);

  const search = () => {
    if (!daysValid) return;
    reportRun.mutate({
      profile: activeProfile,
      ...validityWindow(days),
      companies: [...companySel],
    });
  };

  const { companyRows, personRows, hiddenNoSite } = useMemo(() => {
    const fieldName = (f: FieldLabel) =>
      pickLang(f.override, lang) || pickLang(f.displayName, lang) || f.name;
    const byDateThen = (a: Row & { date: string }, b: Row & { date: string }) =>
      a.date.localeCompare(b.date) || String(a.cells[0]).localeCompare(String(b.cells[0]), lang);

    const companyRows = (report?.companies ?? [])
      .map((c) => ({
        id: c.id,
        date: c.date,
        cells: [c.company, formatCnpj(c.taxId), fieldName(c.field), c.date, daysUntil(c.date)],
      }))
      .sort(byDateThen);

    let hiddenNoSite = 0;
    const personRows: (Row & { date: string })[] = [];
    for (const p of report?.people ?? []) {
      const info = report?.info.get(p.identityId);
      const siteId = norm(info?.siteId);
      if (visibleSiteIds && !siteId) {
        hiddenNoSite++;
        continue;
      }
      if (visibleSiteIds && !visibleSiteIds.has(siteId)) continue;
      personRows.push({
        id: p.id,
        date: p.date,
        cells: [
          info?.name ?? "",
          formatPersonDocument(info?.externalId ?? null),
          p.company ?? "",
          siteNames.get(siteId) ?? info?.siteName ?? "",
          fieldName(p.field),
          p.date,
          daysUntil(p.date),
        ],
      });
    }
    personRows.sort(byDateThen);
    return { companyRows, personRows, hiddenNoSite };
  }, [report, visibleSiteIds, siteNames, lang]);

  const companyColumns: Column[] = [
    { label: t("reportValid.col.company"), width: 45 },
    { label: t("reportValid.col.taxId"), width: 20, kind: "code" },
    { label: t("reportValid.col.field"), width: 50 },
    { label: t("reportValid.col.date"), width: 12, kind: "date" },
    { label: t("reportValid.col.days"), width: 14, kind: "number" },
  ];
  const personColumns: Column[] = [
    { label: t("reportValid.col.person"), width: 40 },
    { label: t("reportValid.col.document"), width: 18, kind: "code" },
    { label: t("reportValid.col.company"), width: 40 },
    { label: t("reportValid.col.site"), width: 30 },
    { label: t("reportValid.col.field"), width: 50 },
    { label: t("reportValid.col.date"), width: 12, kind: "date" },
    { label: t("reportValid.col.days"), width: 14, kind: "number" },
  ];
  const fmtDate = (iso: string) =>
    new Date(`${iso}T00:00:00`).toLocaleDateString(locale, {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });

  const exportExcel = () => {
    if (!applied) return;
    const sheet = (columns: Column[], rows: Row[]) => {
      const ws = XLSX.utils.aoa_to_sheet([
        columns.map((c) => c.label),
        ...rows.map((r) =>
          r.cells.map((v, i) =>
            columns[i].kind === "date"
              ? {
                  t: "n",
                  // Número de série do Excel: data de verdade, sem depender de fuso.
                  v: (Date.parse(`${v}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86_400_000,
                  z: "dd/mm/yyyy",
                }
              : v,
          ),
        ),
      ]);
      ws["!cols"] = columns.map((c) => ({ wch: c.width }));
      if (ws["!ref"]) ws["!autofilter"] = { ref: ws["!ref"] };
      return ws;
    };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      sheet(companyColumns, companyRows),
      t("reportValid.companies"),
    );
    XLSX.utils.book_append_sheet(wb, sheet(personColumns, personRows), t("reportValid.people"));
    const compact = (iso: string) => iso.replaceAll("-", "");
    XLSX.writeFile(wb, `Validades_${compact(applied.from)}_${compact(applied.to)}.xlsx`);
    toast.success(t("reportValid.downloaded"));
  };

  // A lista de pessoas depende dos sites: sem eles, o usuário com escopo veria uma lista vazia.
  const loading = reportRun.isPending || (restrictByUser && sitesQuery.isLoading);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t("reportValid.title")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("reportValid.subtitle")}</p>
      </div>

      <Card>
        <CardContent className="space-y-5 pt-6">
          <div className="grid gap-6 md:grid-cols-[16rem_minmax(0,28rem)_minmax(0,28rem)]">
            <div className="space-y-5">
              <div className="space-y-2">
                <Label htmlFor="validity-days">{t("reportValid.days")}</Label>
                <Input
                  id="validity-days"
                  type="number"
                  min={1}
                  max={MAX_DAYS}
                  value={daysText}
                  onChange={(e) => setDaysText(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !loading && search()}
                  aria-invalid={!daysValid}
                  aria-describedby="validity-days-hint"
                />
                <p
                  id="validity-days-hint"
                  className={
                    daysValid ? "text-xs text-muted-foreground" : "text-xs text-destructive"
                  }
                >
                  {daysValid
                    ? t("reportValid.daysHint")
                    : t("reportValid.daysInvalid", { max: MAX_DAYS })}
                </p>
              </div>
            </div>
            <CheckList
              label={t("reportValid.companies")}
              searchPlaceholder={t("reportPeople.searchCompanies")}
              noMatchLabel={t("reportPeople.searchNoMatch")}
              options={companyOptions}
              selected={companySel}
              onChange={setCompanySel}
              allLabel={t("reportValid.allCompanies")}
              selectedLabel={(count) => t("reportValid.selected", { count })}
              loading={companiesQuery.isLoading}
            />
            <CheckList
              label={t("reportValid.site")}
              searchPlaceholder={t("reportPeople.searchSites")}
              noMatchLabel={t("reportPeople.searchNoMatch")}
              options={siteOptions}
              selected={siteSel}
              onChange={setSiteSel}
              allLabel={t("reportValid.allSites")}
              selectedLabel={(count) => t("reportPeople.selected", { count })}
              loading={sitesQuery.isLoading}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={search} disabled={!daysValid || loading}>
              <SearchIcon busy={loading} className="mr-1" />
              {t("reportValid.search")}
            </Button>
            {loading && progress && progress.total > 0 && (
              <span className="text-sm text-muted-foreground" aria-live="polite">
                {t("reportValid.loadingPeople", progress)}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {reportRun.isError && (
        <p className="flex items-center gap-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {t("reportValid.failed", { error: reportRun.error.message })}
        </p>
      )}
      {sitesQuery.isError && (
        <p className="flex items-center gap-2 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {t("reportValid.failed", { error: (sitesQuery.error as Error).message })}
        </p>
      )}

      {applied && loading && (
        <div className="space-y-2">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      )}

      {applied && report && !loading && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
            <CardTitle className="text-base">
              {t("reportValid.window", { from: fmtDate(applied.from), to: fmtDate(applied.to) })}
            </CardTitle>
            <Button
              variant="outline"
              size="sm"
              onClick={exportExcel}
              disabled={companyRows.length + personRows.length === 0}
            >
              <FileSpreadsheet className="mr-1 h-4 w-4" />
              Excel
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {report.unresolved > 0 && (
              <p className="flex items-center gap-2 text-sm text-[var(--rm-inactive-ink)]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {t("reportValid.unresolved", { count: report.unresolved })}
              </p>
            )}
            {hiddenNoSite > 0 && (
              <p className="flex items-center gap-2 text-sm text-[var(--rm-inactive-ink)]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                {t("reportValid.hiddenNoSite", { count: hiddenNoSite })}
              </p>
            )}
            <Tabs defaultValue="companies">
              <TabsList>
                <TabsTrigger value="companies">
                  {t("reportValid.tabCompanies", { count: companyRows.length })}
                </TabsTrigger>
                <TabsTrigger value="people">
                  {t("reportValid.tabPeople", { count: personRows.length })}
                </TabsTrigger>
              </TabsList>
              <TabsContent value="companies">
                <PagedTable
                  columns={companyColumns}
                  rows={companyRows}
                  empty={t("reportValid.emptyCompanies")}
                  fmtDate={fmtDate}
                />
              </TabsContent>
              <TabsContent value="people">
                <PagedTable
                  columns={personColumns}
                  rows={personRows}
                  empty={t("reportValid.emptyPeople")}
                  fmtDate={fmtDate}
                />
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function PagedTable({
  columns,
  rows,
  empty,
  fmtDate,
}: {
  columns: Column[];
  rows: Row[];
  empty: string;
  fmtDate: (iso: string) => string;
}) {
  const { t } = useT();
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [rows]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));

  if (!rows.length)
    return <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {columns.map((c) => (
                <TableHead
                  key={c.label}
                  className={
                    c.kind === "number" ? "whitespace-nowrap text-right" : "whitespace-nowrap"
                  }
                >
                  {c.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((r) => (
              <TableRow key={r.id}>
                {r.cells.map((v, i) => (
                  <TableCell
                    key={columns[i].label}
                    className={
                      columns[i].kind === "number"
                        ? "text-right tabular-nums"
                        : columns[i].kind
                          ? "whitespace-nowrap tabular-nums"
                          : undefined
                    }
                  >
                    {columns[i].kind === "date" ? fmtDate(String(v)) : v === "" ? "—" : v}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">
            {t("reportPeople.page", { page, total: pages })}
          </span>
          <div className="flex gap-1">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage(page - 1)}
              disabled={page <= 1}
            >
              <ChevronLeft className="h-4 w-4" /> {t("reportPeople.prev")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage(page + 1)}
              disabled={page >= pages}
            >
              {t("reportPeople.next")} <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
