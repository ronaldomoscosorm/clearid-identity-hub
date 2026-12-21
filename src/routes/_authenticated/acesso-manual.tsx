import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, DoorOpen, RefreshCw, Search } from "lucide-react";
import { toast } from "sonner";
import { argusApi, useActiveProfile, useDefaultSiteId } from "@/lib/argus-client";
import { doorCode, sitesByCode } from "@/lib/access-readers";
import { audit } from "@/lib/audit";
import { useCurrentUser } from "@/lib/current-user";
import { supabase } from "@/integrations/supabase/client";
import { dateLocale, useT } from "@/lib/i18n";
import {
  MIN_SEARCH,
  isDocumentSearch,
  registerManualAccess,
  searchDrivers,
  type DriverHit,
} from "@/lib/manual-access";
import { usePermissions } from "@/lib/permissions";
import { useUserScope } from "@/lib/user-scope";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchIcon, Searching } from "@/components/Searching";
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

export const Route = createFileRoute("/_authenticated/acesso-manual")({
  head: () => ({ meta: [{ title: "Acesso manual — Argus ClearID" }] }),
  component: ManualAccessPage,
});

/** Acessos do dia mostrados na tela. */
const TODAY_LIMIT = 100;

interface Reader {
  key: string;
  door: string;
  side: string;
  /** entry/exit contam na permanência e na evacuação; ignore e null, não. */
  direction: string | null;
  /** false = porta sem site identificado (não se sabe se é deste site). */
  ofSite: boolean;
}

const readerLabel = (r: { door: string; side: string }) =>
  [r.door, r.side].filter(Boolean).join(" · ");
const fullName = (d: DriverHit) => [d.firstName, d.lastName].filter(Boolean).join(" ");

function ManualAccessPage() {
  const { t, lang } = useT();
  const locale = dateLocale(lang);
  const qc = useQueryClient();
  const activeProfile = useActiveProfile();
  const headerSiteId = useDefaultSiteId();
  const { filterSites } = useUserScope();
  const { canInsert } = usePermissions("acesso-manual");
  const { data: user } = useCurrentUser();

  const [readerKey, setReaderKey] = useState("");
  const [term, setTerm] = useState("");
  const [applied, setApplied] = useState("");
  const [confirm, setConfirm] = useState<DriverHit | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  const sitesQuery = useQuery({
    queryKey: ["clearid-sites", activeProfile],
    queryFn: () => argusApi.listSites(),
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  // O acesso é registrado no site escolhido no topo da página, se o usuário pode vê-lo.
  const site = useMemo(() => {
    if (!headerSiteId) return null;
    const found = sitesQuery.data?.find(
      (st) => st.siteId.toLowerCase() === headerSiteId.toLowerCase(),
    );
    return found && filterSites([found], activeProfile).length > 0 ? found : null;
  }, [headerSiteId, sitesQuery.data, filterSites, activeProfile]);
  const siteName = site?.name ?? null;

  const typesQuery = useQuery({
    queryKey: ["access-manual-worker-types", activeProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("access_manual_worker_types")
        .select("id, name")
        .eq("profile", activeProfile);
      if (error) throw new Error(error.message);
      return (data ?? []).flatMap((w) => (w.id ? [{ id: w.id, name: w.name ?? "" }] : []));
    },
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  const typeIds = useMemo(() => (typesQuery.data ?? []).map((w) => w.id), [typesQuery.data]);
  const typeName = typesQuery.data?.[0]?.name || "Entregador-Motorista";

  const readersQuery = useQuery({
    queryKey: ["access-manual-readers", activeProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("access_readers_view")
        .select("door, side, direction, site_name")
        .eq("profile", activeProfile)
        .eq("manual_access", true)
        .order("door")
        .order("side");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(activeProfile),
    staleTime: 5 * 60 * 1000,
  });
  // Portas do site liberadas para acesso manual: pelo site gravado na leitora ou, na falta, pelo código no nome da
  // porta. A porta sem site identificado também é listada, depois das do site.
  const readers = useMemo((): Reader[] => {
    if (!siteName) return [];
    const byCode = sitesByCode(sitesQuery.data ?? []);
    const list: Reader[] = [];
    for (const r of readersQuery.data ?? []) {
      if (!r.door) continue;
      const side = r.side ?? "";
      const readerSite = r.site_name ?? byCode.get(doorCode(r.door)) ?? null;
      if (readerSite !== null && readerSite !== siteName) continue;
      list.push({
        key: JSON.stringify([r.door, side]),
        door: r.door,
        side,
        direction: r.direction,
        ofSite: readerSite !== null,
      });
    }
    return list.sort((a, b) => Number(b.ofSite) - Number(a.ofSite));
  }, [siteName, sitesQuery.data, readersQuery.data]);
  const reader = readers.find((r) => r.key === readerKey) ?? null;

  // Trocar de cliente ou de site recomeça a tela.
  useEffect(() => {
    setReaderKey("");
    setTerm("");
    setApplied("");
  }, [activeProfile, siteName]);

  const searchQuery = useQuery({
    queryKey: ["access-manual-search", activeProfile, applied, typeIds],
    queryFn: () => searchDrivers(applied, typeIds),
    enabled: applied.length >= MIN_SEARCH && typeIds.length > 0,
    retry: false,
    staleTime: 0,
  });

  const todayQuery = useQuery({
    queryKey: ["access-manual-today", activeProfile, siteName],
    queryFn: async () => {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const { data, error } = await supabase
        .from("access_events_view")
        .select("id, event_timestamp, full_name, external_id, door, side, imported_by")
        .eq("profile", activeProfile)
        .eq("source", "manual")
        .eq("site_name", siteName ?? "")
        .gte("event_timestamp", start.toISOString())
        .order("event_timestamp", { ascending: false })
        .limit(TODAY_LIMIT);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(activeProfile) && Boolean(siteName),
    refetchOnMount: "always",
  });

  const register = useMutation({
    mutationFn: async (driver: DriverHit) => {
      if (!reader || !site || !user?.username) throw new Error(t("manualAccess.notReady"));
      const saved = await registerManualAccess({
        profile: activeProfile,
        door: reader.door,
        side: reader.side,
        driver,
        siteName: site.name,
        siteId: site.siteId,
        registeredBy: user.username,
      });
      return { ...saved, driver, door: readerLabel(reader), siteName: site.name };
    },
    onSuccess: ({ eventId, registeredAt, driver, door, siteName: where }) => {
      audit({
        action: "created",
        entityType: "access_manual",
        entityId: String(eventId),
        entityLabel: fullName(driver),
        summary: `Registrou o acesso manual de ${fullName(driver)} na porta ${door}`,
        details: { door, site: where, identityId: driver.identityId, registeredAt },
      });
      toast.success(
        t("manualAccess.saved", {
          name: fullName(driver),
          time: new Date(registeredAt).toLocaleTimeString(locale),
        }),
      );
      setConfirm(null);
      setTerm("");
      setApplied("");
      void qc.invalidateQueries({ queryKey: ["access-manual-today", activeProfile] });
      searchInput.current?.focus();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const text = term.trim();
    if (text.length < MIN_SEARCH) {
      toast.error(t("manualAccess.searchMin", { min: MIN_SEARCH }));
      return;
    }
    if (text === applied) void searchQuery.refetch();
    else setApplied(text);
  };

  const sitePending = Boolean(headerSiteId) && sitesQuery.isLoading;
  const blocked = !siteName
    ? sitePending
      ? null
      : t(sitesQuery.isError ? "manualAccess.siteError" : "manualAccess.chooseSite")
    : typesQuery.isError
      ? t("manualAccess.setupError", { error: (typesQuery.error as Error).message })
      : typesQuery.isSuccess && typeIds.length === 0
        ? t("manualAccess.noType")
        : readersQuery.isError
          ? (readersQuery.error as Error).message
          : readersQuery.isSuccess && readers.length === 0
            ? t("manualAccess.noDoors")
            : null;
  const loading = sitePending || typesQuery.isLoading || readersQuery.isLoading;
  const result = searchQuery.data;
  const counts = reader?.direction === "entry" || reader?.direction === "exit";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {t("manualAccess.title")}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("manualAccess.subtitle", { type: typeName })}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {siteName ? t("manualAccess.cardTitle", { site: siteName }) : t("manualAccess.title")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <Skeleton className="h-20 w-full" />
          ) : blocked ? (
            <p className="text-sm text-muted-foreground">{blocked}</p>
          ) : (
            <>
              <form
                onSubmit={onSearch}
                className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end"
              >
                <div className="space-y-2">
                  <Label htmlFor="am-door">{t("manualAccess.door")}</Label>
                  <Select value={readerKey} onValueChange={setReaderKey}>
                    <SelectTrigger id="am-door">
                      <SelectValue placeholder={t("manualAccess.doorHint")} />
                    </SelectTrigger>
                    <SelectContent>
                      {readers.map((r) => (
                        <SelectItem key={r.key} value={r.key}>
                          {readerLabel(r)}
                          {!r.ofSite && ` (${t("manualAccess.doorNoSite")})`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="am-search">{t("manualAccess.search")}</Label>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="am-search"
                      ref={searchInput}
                      value={term}
                      onChange={(e) => setTerm(e.target.value)}
                      placeholder={t("manualAccess.searchHint")}
                      autoComplete="off"
                      className="pl-8"
                    />
                  </div>
                </div>
                <Button type="submit" disabled={searchQuery.isFetching}>
                  <SearchIcon busy={searchQuery.isFetching} className="mr-2" />
                  {t("common.search")}
                </Button>
              </form>
              {reader && !counts && (
                <p className="flex items-start gap-2 text-sm text-muted-foreground">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  {t("manualAccess.doorNotClassified")}
                </p>
              )}

              {!applied ? null : searchQuery.isFetching ? (
                <Searching />
              ) : searchQuery.isError ? (
                <p className="text-sm text-destructive">{(searchQuery.error as Error).message}</p>
              ) : result ? (
                <div className="space-y-2">
                  {result.drivers.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {result.otherTypes > 0
                        ? t("manualAccess.onlyOtherTypes", {
                            count: result.otherTypes,
                            type: typeName,
                          })
                        : t(
                            isDocumentSearch(applied)
                              ? "manualAccess.notFoundDocument"
                              : "manualAccess.notFoundName",
                          )}
                    </p>
                  ) : (
                    <div className="rounded-md border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>{t("manualAccess.col.name")}</TableHead>
                            <TableHead>{t("manualAccess.col.document")}</TableHead>
                            <TableHead>{t("manualAccess.col.company")}</TableHead>
                            <TableHead className="w-10" />
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {result.drivers.map((d) => (
                            <TableRow key={d.identityId}>
                              <TableCell className="font-medium text-foreground">
                                {fullName(d)}
                                {!d.active && (
                                  <Badge variant="secondary" className="ml-2">
                                    {t("manualAccess.inactive")}
                                  </Badge>
                                )}
                              </TableCell>
                              <TableCell className="whitespace-nowrap">
                                {d.document || "—"}
                              </TableCell>
                              <TableCell>{d.company || "—"}</TableCell>
                              <TableCell className="py-1 text-right">
                                <Button
                                  size="sm"
                                  onClick={() => setConfirm(d)}
                                  disabled={!canInsert || !reader || !d.active}
                                  title={
                                    !d.active
                                      ? t("manualAccess.inactiveHint")
                                      : !reader
                                        ? t("manualAccess.doorHint")
                                        : undefined
                                  }
                                >
                                  <DoorOpen className="mr-2 h-4 w-4" />
                                  {t("manualAccess.register")}
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                  {result.truncated && (
                    <p className="text-sm text-muted-foreground">{t("manualAccess.truncated")}</p>
                  )}
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      {siteName && !blocked && (
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">
              {t("manualAccess.today")}
              {(todayQuery.data?.length ?? 0) > 0 && (
                <span className="ml-2 font-normal text-muted-foreground">
                  ({todayQuery.data?.length})
                </span>
              )}
            </CardTitle>
            <Button
              variant="outline"
              size="sm"
              onClick={() => todayQuery.refetch()}
              disabled={todayQuery.isFetching}
            >
              <RefreshCw
                className={`mr-1 h-4 w-4 ${todayQuery.isFetching ? "animate-spin" : ""}`}
              />
              {t("visits.refresh")}
            </Button>
          </CardHeader>
          <CardContent>
            {todayQuery.isLoading ? (
              <Searching />
            ) : todayQuery.isError ? (
              <p className="text-sm text-destructive">{(todayQuery.error as Error).message}</p>
            ) : (todayQuery.data?.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground">{t("manualAccess.todayEmpty")}</p>
            ) : (
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="whitespace-nowrap">
                        {t("manualAccess.col.when")}
                      </TableHead>
                      <TableHead>{t("manualAccess.col.name")}</TableHead>
                      <TableHead>{t("manualAccess.col.document")}</TableHead>
                      <TableHead>{t("manualAccess.door")}</TableHead>
                      <TableHead>{t("manualAccess.col.by")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {todayQuery.data?.map((e) => (
                      <TableRow key={e.id}>
                        <TableCell className="whitespace-nowrap">
                          {e.event_timestamp
                            ? new Date(e.event_timestamp).toLocaleString(locale)
                            : "—"}
                        </TableCell>
                        <TableCell className="font-medium text-foreground">
                          {e.full_name || "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">{e.external_id || "—"}</TableCell>
                        <TableCell>
                          {readerLabel({ door: e.door ?? "", side: e.side ?? "" })}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {e.imported_by || "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("manualAccess.confirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm &&
                reader &&
                t("manualAccess.confirmText", {
                  name: fullName(confirm),
                  document: confirm.document || "—",
                  door: readerLabel(reader),
                })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={register.isPending}>
              {t("common.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={register.isPending || !confirm}
              onClick={(e) => {
                e.preventDefault();
                if (confirm) register.mutate(confirm);
              }}
            >
              {t("manualAccess.register")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
