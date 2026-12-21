import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Search, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { doorCode, sitesByCode } from "@/lib/access-readers";
import { argusApi, useActiveProfile } from "@/lib/argus-client";
import { audit } from "@/lib/audit";
import { supabase } from "@/integrations/supabase/client";
import { dateLocale, useT } from "@/lib/i18n";
import { usePermissions } from "@/lib/permissions";
import { matchesSearch } from "@/lib/text-search";
import { useUserScope } from "@/lib/user-scope";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Searching } from "@/components/Searching";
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
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export const Route = createFileRoute("/_authenticated/leitoras")({
  head: () => ({ meta: [{ title: "Leitoras — Argus ClearID" }] }),
  component: ReadersPage,
});

/** entry = entrada da unidade, exit = saída da unidade, ignore = porta interna. */
type Direction = "entry" | "exit" | "ignore";

interface ReaderRow {
  door: string;
  side: string;
  events: number;
  lastEventAt: string | null;
  /** Direção deduzida do lado ("Entrada"/"Saída"); vale enquanto não há classificação. */
  bySide: Direction | null;
  /** Classificação gravada no catálogo; null = não classificada (vale a do lado). */
  direction: Direction | null;
  siteName: string | null;
  /** A tela Acesso manual aceita registros nesta leitora. */
  manualAccess: boolean;
  /** Site da leitora para a separação por cliente: o gravado ou, na falta, o do código da porta. */
  site: string | null;
  /** Parcela (0–1) dos dias de uso em que a leitora foi a primeira/última leitura do dia da pessoa. */
  usage: { first: number; last: number } | null;
  suggestion: Direction | null;
}

interface ReaderChange {
  door: string;
  side: string;
  direction: Direction | null;
  site_name: string | null;
  manual_access: boolean;
}

/** Valores de "sem escolha" nos dropdowns (o Select não aceita valor vazio). */
const AUTO = "__auto__";
const ALL = "__all__";
const PENDING = "__pending__";

const PAGE_SIZE = 50;
const BATCH = 1000;
/** Janela (dias) e amostra mínima (pessoas-dia) para sugerir uma classificação. */
const USAGE_DAYS = 30;
const MIN_SAMPLE = 20;

const asDirection = (v: string | null | undefined): Direction | null =>
  v === "entry" || v === "exit" || v === "ignore" ? v : null;

const keyOf = (door: string, side: string) => `${door}\u0000${side}`;

/**
 * Sugestão pelo uso: leitora de perímetro é a primeira (entrada) ou a última (saída)
 * leitura do dia das pessoas; porta interna quase nunca é uma nem outra. As parcelas
 * são sobre pessoas-dia, para não se diluírem onde se cruza a portaria várias vezes.
 */
function suggest(personDays: number, first: number, last: number): Direction | null {
  if (personDays < MIN_SAMPLE) return null;
  if (first >= 0.5 && first >= 2 * last) return "entry";
  if (last >= 0.5 && last >= 2 * first) return "exit";
  if (first < 0.15 && last < 0.15) return "ignore";
  return null;
}

/** Lê todas as linhas de uma consulta paginada (o servidor limita as linhas por requisição). */
async function fetchAll<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null; count: number | null }>,
): Promise<T[]> {
  const all: T[] = [];
  for (;;) {
    const { data, error, count } = await page(all.length, all.length + BATCH - 1);
    if (error) throw new Error(error.message);
    if (!data?.length) break;
    all.push(...data);
    if (all.length >= (count ?? 0)) break;
  }
  return all;
}

function ReadersPage() {
  const { t, lang } = useT();
  const qc = useQueryClient();
  const activeProfile = useActiveProfile();
  const { filterSites, restrictByUser } = useUserScope();
  const { canUpdate } = usePermissions("leitoras");

  const [search, setSearch] = useState("");
  const [classFilter, setClassFilter] = useState<string>(ALL);
  const [siteFilter, setSiteFilter] = useState<string>(ALL);
  const [page, setPage] = useState(1);
  const [confirmBulk, setConfirmBulk] = useState(false);

  // Leitoras vistas nos eventos do cliente, com a quantidade de eventos de cada uma.
  const readersQuery = useQuery({
    queryKey: ["access-readers-seen", activeProfile],
    queryFn: () =>
      fetchAll((from, to) =>
        supabase
          .from("access_readers_view")
          .select("door, side, events, last_event_at, direction_by_side", { count: "exact" })
          .eq("profile", activeProfile)
          .order("door")
          .order("side")
          .range(from, to),
      ),
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  // Classificação gravada (catálogo).
  const catalogQuery = useQuery({
    queryKey: ["access-readers-catalog", activeProfile],
    queryFn: () =>
      fetchAll((from, to) =>
        supabase
          .from("access_readers")
          .select("door, side, direction, site_name, manual_access", { count: "exact" })
          .eq("profile", activeProfile)
          .order("door")
          .order("side")
          .range(from, to),
      ),
    enabled: Boolean(activeProfile),
  });
  // Uso de cada leitora, base da sugestão. Se falhar, a tela segue sem sugestões.
  const usageQuery = useQuery({
    queryKey: ["access-readers-usage", activeProfile],
    queryFn: () =>
      fetchAll((from, to) =>
        supabase
          .rpc(
            "access_readers_usage",
            {
              p_profile: activeProfile,
              p_days: USAGE_DAYS,
              p_time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
            { count: "exact" },
          )
          .range(from, to),
      ),
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const sitesQuery = useQuery({
    queryKey: ["clearid-sites", activeProfile],
    queryFn: () => argusApi.listSites(),
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  // Se o ClearID falhar, valem os sites que aparecem nos eventos do cliente.
  const eventSitesQuery = useQuery({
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
  const sitesLoading = sitesQuery.isLoading || eventSitesQuery.isLoading;

  const knownSites = useMemo(
    (): { name: string; siteId?: string }[] =>
      sitesQuery.data?.map((st) => ({ name: st.name, siteId: st.siteId })) ??
      (eventSitesQuery.data?.sites ?? []).map((name) => ({ name })),
    [sitesQuery.data, eventSitesQuery.data],
  );
  // Sites do cliente ativo liberados para o usuário (mesma regra dos relatórios).
  const allowedSites = useMemo(
    () =>
      new Set(
        filterSites(knownSites, activeProfile)
          .map((st) => st.name)
          .filter(Boolean),
      ),
    [knownSites, filterSites, activeProfile],
  );

  const allRows = useMemo((): ReaderRow[] => {
    const siteByCode = sitesByCode(knownSites);
    const catalog = new Map((catalogQuery.data ?? []).map((c) => [keyOf(c.door, c.side), c]));
    const usage = new Map((usageQuery.data ?? []).map((u) => [keyOf(u.door, u.side), u]));
    return (readersQuery.data ?? []).map((r) => {
      const door = r.door ?? "";
      const side = r.side ?? "";
      const c = catalog.get(keyOf(door, side));
      const u = usage.get(keyOf(door, side));
      const first = u && u.person_days > 0 ? u.first_of_day / u.person_days : 0;
      const last = u && u.person_days > 0 ? u.last_of_day / u.person_days : 0;
      return {
        door,
        side,
        events: r.events ?? 0,
        lastEventAt: r.last_event_at,
        bySide: asDirection(r.direction_by_side),
        direction: asDirection(c?.direction),
        siteName: c?.site_name ?? null,
        manualAccess: c?.manual_access ?? false,
        site: c?.site_name ?? siteByCode.get(doorCode(door)) ?? null,
        usage: u && u.person_days >= MIN_SAMPLE ? { first, last } : null,
        suggestion: u ? suggest(u.person_days, first, last) : null,
      };
    });
  }, [readersQuery.data, catalogQuery.data, usageQuery.data, knownSites]);

  // Separação por cliente: só as leitoras dos sites liberados. A leitora sem site
  // identificado continua visível, para que o site possa ser informado.
  const rows = useMemo(
    () =>
      restrictByUser ? allRows.filter((r) => r.site === null || allowedSites.has(r.site)) : allRows,
    [allRows, restrictByUser, allowedSites],
  );
  const noSites = restrictByUser && !sitesLoading && allowedSites.size === 0;

  const siteOptions = useMemo(() => {
    const names = new Set(allowedSites);
    // Sites já gravados continuam escolhíveis mesmo fora da lista do ClearID.
    for (const r of rows) if (r.siteName) names.add(r.siteName);
    return [...names].sort((a, b) => a.localeCompare(b, lang));
  }, [allowedSites, rows, lang]);

  const filtered = useMemo(
    () =>
      rows.filter((r) => {
        if (!matchesSearch(search, r.door, r.side)) return false;
        const classOk =
          classFilter === ALL ||
          (classFilter === PENDING ? r.direction === null : r.direction === classFilter);
        return classOk && (siteFilter === ALL || r.site === siteFilter);
      }),
    [rows, search, classFilter, siteFilter],
  );
  const pendingCount = useMemo(() => rows.filter((r) => r.direction === null).length, [rows]);
  // Sugestões que o "aplicar todas" grava: só as leitoras ainda sem classificação.
  const bulk = useMemo(
    () => filtered.filter((r) => r.direction === null && r.suggestion !== null),
    [filtered],
  );

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const visible = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  useEffect(() => {
    setPage(1);
  }, [search, classFilter, siteFilter, activeProfile]);
  useEffect(() => {
    setSiteFilter(ALL);
  }, [activeProfile]);

  const save = useMutation({
    mutationFn: async (changes: ReaderChange[]) => {
      const { error } = await supabase.from("access_readers").upsert(
        changes.map((c) => ({ profile: activeProfile, ...c })),
        { onConflict: "profile,door,side" },
      );
      if (error) throw new Error(error.message);
    },
    onSuccess: (_data, changes) => {
      const one = changes.length === 1 ? changes[0] : null;
      audit({
        action: "updated",
        entityType: "access_reader",
        entityLabel: one ? [one.door, one.side].filter(Boolean).join(" · ") : null,
        summary: one
          ? `Configurou a leitora ${[one.door, one.side].filter(Boolean).join(" · ")}`
          : `Classificou ${changes.length} leitoras pelas sugestões`,
        details: one
          ? { direction: one.direction, site: one.site_name, manualAccess: one.manual_access }
          : { count: changes.length },
      });
      toast.success(one ? t("readers.saved") : t("readers.savedMany", { count: changes.length }));
      setConfirmBulk(false);
      void qc.invalidateQueries({ queryKey: ["access-manual-readers", activeProfile] });
      return qc.invalidateQueries({ queryKey: ["access-readers-catalog", activeProfile] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const change = (
    r: ReaderRow,
    patch: Partial<Pick<ReaderChange, "direction" | "site_name" | "manual_access">>,
  ) =>
    save.mutate([
      {
        door: r.door,
        side: r.side,
        direction: r.direction,
        site_name: r.siteName,
        manual_access: r.manualAccess,
        ...patch,
      },
    ]);

  const directionLabel = (d: Direction) =>
    t(d === "entry" ? "readers.entry" : d === "exit" ? "readers.exit" : "readers.internal");
  const autoLabel = (r: ReaderRow) =>
    t("readers.auto", {
      direction: r.bySide ? directionLabel(r.bySide).toLowerCase() : t("readers.noDirection"),
    });
  const pct = (v: number) => Math.round(v * 100);
  const loading =
    readersQuery.isLoading || catalogQuery.isLoading || (restrictByUser && sitesLoading);
  const locked = !canUpdate || save.isPending;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t("readers.title")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("readers.subtitle")}</p>
      </div>

      <Card>
        <CardHeader className="gap-3 sm:flex sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
          <div>
            <CardTitle className="text-base">{t("readers.listTitle")}</CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("readers.summary", { total: rows.length, pending: pendingCount })}
            </p>
          </div>
          <Button
            variant="outline"
            onClick={() => setConfirmBulk(true)}
            disabled={locked || bulk.length === 0}
          >
            <Wand2 className="mr-2 h-4 w-4" />
            {t("readers.applyAll", { count: bulk.length })}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="rd-search">{t("readers.search")}</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="rd-search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t("readers.searchHint")}
                  className="pl-8"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="rd-class">{t("readers.col.class")}</Label>
              <Select value={classFilter} onValueChange={setClassFilter}>
                <SelectTrigger id="rd-class">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t("readers.all")}</SelectItem>
                  <SelectItem value={PENDING}>{t("readers.pendingFilter")}</SelectItem>
                  <SelectItem value="entry">{t("readers.entry")}</SelectItem>
                  <SelectItem value="exit">{t("readers.exit")}</SelectItem>
                  <SelectItem value="ignore">{t("readers.internal")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="rd-site">{t("readers.col.site")}</Label>
              <Select value={siteFilter} onValueChange={setSiteFilter}>
                <SelectTrigger id="rd-site">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{t("readers.allSites")}</SelectItem>
                  {siteOptions.map((s) => (
                    <SelectItem key={s} value={s}>
                      {s}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {!canUpdate && <p className="text-sm text-muted-foreground">{t("readers.readOnly")}</p>}
          {(readersQuery.isError || catalogQuery.isError) && (
            <p className="flex items-center gap-2 text-sm text-destructive">
              <AlertTriangle className="h-4 w-4" />
              {((readersQuery.error ?? catalogQuery.error) as Error).message}
            </p>
          )}
          {usageQuery.isError && (
            <p className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-4 w-4" />
              {t("readers.noSuggestions", { error: (usageQuery.error as Error).message })}
            </p>
          )}

          {loading ? (
            <Searching />
          ) : filtered.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {noSites
                ? t("readers.noSites")
                : rows.length === 0
                  ? t("readers.empty")
                  : t("readers.noMatch")}
            </p>
          ) : (
            <>
              <div className="overflow-x-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("readers.col.reader")}</TableHead>
                      <TableHead className="text-right">{t("readers.col.events")}</TableHead>
                      <TableHead>{t("readers.col.lastEvent")}</TableHead>
                      <TableHead>{t("readers.col.usage", { days: USAGE_DAYS })}</TableHead>
                      <TableHead>{t("readers.col.suggestion")}</TableHead>
                      <TableHead>{t("readers.col.class")}</TableHead>
                      <TableHead>{t("readers.col.site")}</TableHead>
                      <TableHead>{t("readers.col.manual")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visible.map((r) => (
                      <TableRow key={keyOf(r.door, r.side)}>
                        <TableCell>
                          <div className="font-medium">{r.door || "—"}</div>
                          {r.side && <div className="text-xs text-muted-foreground">{r.side}</div>}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {r.events.toLocaleString(dateLocale(lang))}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          {r.lastEventAt
                            ? new Date(r.lastEventAt).toLocaleString(dateLocale(lang))
                            : "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                          {r.usage
                            ? t("readers.usage", {
                                first: pct(r.usage.first),
                                last: pct(r.usage.last),
                              })
                            : usageQuery.isSuccess
                              ? t("readers.fewReadings")
                              : "—"}
                        </TableCell>
                        <TableCell>
                          {r.suggestion === null ? (
                            <span className="text-sm text-muted-foreground">—</span>
                          ) : r.suggestion === r.direction ? (
                            <span className="inline-flex items-center gap-1 text-sm text-muted-foreground">
                              <Check className="h-3.5 w-3.5" />
                              {directionLabel(r.suggestion)}
                            </span>
                          ) : (
                            <div className="flex items-center gap-2">
                              <Badge variant="outline" className="whitespace-nowrap">
                                {directionLabel(r.suggestion)}
                              </Badge>
                              {r.direction === null && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 px-2"
                                  disabled={locked}
                                  onClick={() => change(r, { direction: r.suggestion })}
                                >
                                  {t("readers.apply")}
                                </Button>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Select
                            value={r.direction ?? AUTO}
                            onValueChange={(v) =>
                              change(r, { direction: v === AUTO ? null : asDirection(v) })
                            }
                            disabled={locked}
                          >
                            <SelectTrigger className="h-8 w-52" aria-label={t("readers.col.class")}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={AUTO}>{autoLabel(r)}</SelectItem>
                              <SelectItem value="entry">{t("readers.entry")}</SelectItem>
                              <SelectItem value="exit">{t("readers.exit")}</SelectItem>
                              <SelectItem value="ignore">{t("readers.internal")}</SelectItem>
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell>
                          <Select
                            value={r.siteName ?? AUTO}
                            onValueChange={(v) => change(r, { site_name: v === AUTO ? null : v })}
                            disabled={locked}
                          >
                            <SelectTrigger className="h-8 w-52" aria-label={t("readers.col.site")}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={AUTO}>{t("readers.siteAuto")}</SelectItem>
                              {siteOptions.map((s) => (
                                <SelectItem key={s} value={s}>
                                  {s}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell>
                          <Switch
                            checked={r.manualAccess}
                            onCheckedChange={(v) => change(r, { manual_access: v })}
                            disabled={locked}
                            aria-label={t("readers.col.manual")}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">
                  {t("readers.page", { page: current, total: totalPages, count: filtered.length })}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage(current - 1)}
                    disabled={current <= 1}
                  >
                    <ChevronLeft className="h-4 w-4" />
                    {t("readers.prev")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage(current + 1)}
                    disabled={current >= totalPages}
                  >
                    {t("readers.next")}
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <AlertDialog open={confirmBulk} onOpenChange={setConfirmBulk}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("readers.applyAllTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("readers.applyAllDesc", { count: bulk.length })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={save.isPending}>{t("readers.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={save.isPending || bulk.length === 0}
              onClick={(e) => {
                e.preventDefault();
                save.mutate(
                  bulk.map((r) => ({
                    door: r.door,
                    side: r.side,
                    direction: r.suggestion,
                    site_name: r.siteName,
                    manual_access: r.manualAccess,
                  })),
                );
              }}
            >
              {t("readers.apply")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
