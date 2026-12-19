import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Search, Plus, RefreshCw, LogIn, LogOut, Loader2, Trash2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { argusApi, ArgusApiError, type VisitEvent, type VisitVisitor } from "@/lib/argus-client";
import { dateLocale, useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CredentialsDialog } from "@/components/CredentialsDialog";
import { SearchIcon, Searching } from "@/components/Searching";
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

export const Route = createFileRoute("/_authenticated/visitas/")({
  head: () => ({ meta: [{ title: "Visitas — Argus ClearID" }] }),
  component: VisitasPage,
});

function formatDate(iso?: string | null) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(dateLocale());
  } catch {
    return iso;
  }
}

/**
 * Situação pelos horários de entrada e saída: em `visitorState` o ClearID devolve
 * Active/Inactive, e Inactive serve tanto para quem não chegou quanto para quem já saiu.
 */
function visitorStage(v: VisitVisitor): "expected" | "checkedIn" | "checkedOut" {
  if (!v.checkinTimestampUtc) return "expected";
  // A saída só vale se for posterior à última entrada.
  return v.checkoutTimestampUtc &&
    Date.parse(v.checkoutTimestampUtc) >= Date.parse(v.checkinTimestampUtc)
    ? "checkedOut"
    : "checkedIn";
}

function visitorStateBadge(v: VisitVisitor, t: (k: string) => string) {
  const stage = visitorStage(v);
  if (stage === "checkedIn") return <Badge>{t("visits.state.checkedIn")}</Badge>;
  if (stage === "checkedOut")
    return <Badge variant="secondary">{t("visits.state.checkedOut")}</Badge>;
  return <Badge variant="outline">{t("visits.state.expected")}</Badge>;
}

function VisitasPage() {
  const { t } = useT();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [applied, setApplied] = useState("");

  const query = useQuery({
    queryKey: ["visits", applied],
    queryFn: () => argusApi.listVisits({ searchTerm: applied || undefined, take: 50 }),
    retry: false,
  });

  const visits = query.data ?? [];

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("visits.title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("visits.subtitle")}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => query.refetch()}
            disabled={query.isFetching}
          >
            <RefreshCw className={`mr-1 h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />
            {t("visits.refresh")}
          </Button>
          <Button size="sm" asChild>
            <Link to="/visitas/nova">
              <Plus className="mr-1 h-4 w-4" /> {t("visits.newVisit")}
            </Link>
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="flex gap-2 p-4">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && setApplied(search.trim())}
              placeholder={t("visits.searchPlaceholder")}
              className="pl-8"
            />
          </div>
          <Button onClick={() => setApplied(search.trim())} disabled={query.isFetching}>
            <SearchIcon busy={query.isFetching} className="mr-1" />
            {t("common.search")}
          </Button>
        </CardContent>
      </Card>

      {query.isLoading ? (
        <Searching className="py-10" />
      ) : query.isError ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {(query.error as ArgusApiError).message}
        </div>
      ) : visits.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t("visits.emptyState")}</p>
      ) : (
        <div className="space-y-4">
          {visits.map((v) => (
            <VisitCard
              key={v.visitEventId}
              visit={v}
              onChanged={() => qc.invalidateQueries({ queryKey: ["visits"] })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Uma visita, com seus visitantes e as ações de portaria. */
function VisitCard({ visit, onChanged }: { visit: VisitEvent; onChanged: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);

  const del = useMutation({
    mutationFn: () => argusApi.deleteVisit(visit.visitEventId),
    onSuccess: () => {
      toast.success(t("visits.deletedToast"));
      setConfirmDelete(false);
      onChanged();
    },
    onError: (e) => toast.error((e as ArgusApiError).message, { duration: 10000 }),
  });

  const visitorsQuery = useQuery({
    queryKey: ["visit-visitors", visit.visitEventId],
    queryFn: () => argusApi.listVisitVisitors(visit.visitEventId),
    retry: false,
  });
  const visitors = visitorsQuery.data ?? [];

  const reload = async () => {
    setSel(new Set());
    await qc.invalidateQueries({ queryKey: ["visit-visitors", visit.visitEventId] });
    onChanged();
  };

  const checkIn = useMutation({
    mutationFn: (ids: string[]) => argusApi.checkInVisitors(visit.visitEventId, ids),
    onSuccess: async (_r, ids) => {
      toast.success(t("visits.checkedInToast", { n: ids.length }));
      await reload();
    },
    onError: (e) => toast.error((e as ArgusApiError).message, { duration: 10000 }),
  });

  const checkOut = useMutation({
    mutationFn: (ids: string[]) => argusApi.checkOutVisitors(visit.visitEventId, ids),
    onSuccess: async (_r, ids) => {
      toast.success(t("visits.checkedOutToast", { n: ids.length }));
      await reload();
    },
    onError: (e) => toast.error((e as ArgusApiError).message, { duration: 10000 }),
  });

  const busy = checkIn.isPending || checkOut.isPending;
  const toggle = (id: string) =>
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selected = visitors.filter((v) => sel.has(v.visitorId));
  const toCheckIn = selected.filter((v) => visitorStage(v) !== "checkedIn").map((v) => v.visitorId);
  const toCheckOut = selected
    .filter((v) => visitorStage(v) === "checkedIn")
    .map((v) => v.visitorId);

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="text-base">{visit.visitEventName || "—"}</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            {formatDate(visit.startDateTimeUtc)} → {formatDate(visit.endDateTimeUtc)}
          </p>
          {visit.reason && <p className="mt-1 text-xs text-muted-foreground">{visit.reason}</p>}
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={(visit.status ?? "").toLowerCase() === "approved" ? "default" : "outline"}>
            {visit.status || "—"}
          </Badge>
          <Button variant="ghost" size="icon" title={t("visits.editVisit")} asChild>
            <Link to="/visitas/$id" params={{ id: visit.visitEventId }}>
              <Pencil className="h-4 w-4" />
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            title={t("visits.deleteVisit")}
            className="text-destructive hover:text-destructive"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {visitorsQuery.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : visitors.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("visits.noVisitors")}</p>
        ) : (
          <>
            <div className="space-y-1">
              {visitors.map((v) => (
                <div
                  key={v.visitorId}
                  className="flex items-center gap-2 rounded border p-2 text-sm"
                >
                  <Checkbox
                    checked={sel.has(v.visitorId)}
                    onCheckedChange={() => toggle(v.visitorId)}
                    disabled={busy}
                  />
                  <span className="flex-1">
                    {[v.firstName, v.lastName].filter(Boolean).join(" ") || "—"}
                    {v.email && (
                      <span className="ml-2 text-xs text-muted-foreground">{v.email}</span>
                    )}
                  </span>
                  {visitorStateBadge(v, t)}
                  {v.identityId ? (
                    <CredentialsDialog identityId={v.identityId} />
                  ) : (
                    // Sem identityId não dá para atribuir credencial (API exige).
                    <span className="text-xs text-muted-foreground">
                      {t("visits.noIdentityForCredential")}
                    </span>
                  )}
                </div>
              ))}
            </div>

            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={toCheckIn.length === 0 || busy}
                onClick={() => checkIn.mutate(toCheckIn)}
              >
                {checkIn.isPending ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <LogIn className="mr-1 h-4 w-4" />
                )}
                {t("visits.checkIn")}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={toCheckOut.length === 0 || busy}
                onClick={() => checkOut.mutate(toCheckOut)}
              >
                {checkOut.isPending ? (
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <LogOut className="mr-1 h-4 w-4" />
                )}
                {t("visits.checkOut")}
              </Button>
            </div>
          </>
        )}
      </CardContent>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("visits.confirmDeleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("visits.confirmDeleteDesc", { name: visit.visitEventName || "—" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={del.isPending}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={del.isPending}
              onClick={(e) => {
                e.preventDefault();
                del.mutate();
              }}
            >
              {del.isPending ? t("common.saving") : t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
