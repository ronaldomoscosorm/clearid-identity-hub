import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  argusApi,
  useActiveProfile,
  type ArgusApiError,
  type VisitEvent,
  type VisitVisitor,
} from "@/lib/argus-client";
import { Searching } from "@/components/Searching";
import { VisitForm } from "@/components/VisitForm";
import { dateLocale, useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const Route = createFileRoute("/_authenticated/visita-express/")({
  head: () => ({ meta: [{ title: "Visita Express — Argus ClearID" }] }),
  component: VisitaExpressPage,
});

/** Visitas agendadas por página. */
const PAGE_SIZE = 5;
/** Máximo de visitas agendadas trazidas do ClearID. */
const MAX_VISITS = 200;

function VisitaExpressPage() {
  return <VisitForm express afterHeader={(siteId) => <ScheduledVisits siteId={siteId} />} />;
}

function formatDate(iso?: string | null) {
  if (!iso) return "—";
  // Datas do ClearID são UTC e podem vir sem o sufixo de fuso.
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);
  return isNaN(d.getTime())
    ? iso
    : d.toLocaleString(dateLocale(), { dateStyle: "short", timeStyle: "short" });
}

const visitorName = (v: VisitVisitor) =>
  [v.firstName, v.lastName].filter(Boolean).join(" ") || v.email || "—";

/**
 * Visitas do site do formulário com alguém ainda sem check-in, para alterar sem sair da
 * Visita Express.
 */
function ScheduledVisits({ siteId }: { siteId: string }) {
  const { t } = useT();
  const activeProfile = useActiveProfile();
  const [page, setPage] = useState(1);
  const [toDelete, setToDelete] = useState<VisitEvent | null>(null);
  const del = useMutation({
    mutationFn: (visitEventId: string) => argusApi.deleteVisit(visitEventId),
    onSuccess: () => {
      toast.success(t("visits.deletedToast"));
      setToDelete(null);
      query.refetch();
    },
    onError: (e) => toast.error((e as ArgusApiError).message, { duration: 10000 }),
  });
  // Cliente e site fazem parte da consulta: trocar qualquer um deles relê a lista.
  const query = useQuery({
    queryKey: ["visits", "express-scheduled", activeProfile, siteId],
    queryFn: () =>
      argusApi.listVisits({ futureOnly: true, take: MAX_VISITS, siteId: siteId || undefined }),
    retry: false,
    // Sempre relê ao entrar na tela, mesmo com lista em cache.
    refetchOnMount: "always",
  });
  useEffect(() => {
    setPage(1);
  }, [activeProfile, siteId]);
  // O ClearID devolve só Active/Inactive em `visitorState`: quem já entrou tem hora de check-in.
  const visits = (query.data ?? [])
    .map((v) => ({ ...v, pending: (v.visitors ?? []).filter((p) => !p.checkinTimestampUtc) }))
    .filter((v) => v.pending.length > 0)
    .sort((a, b) => (a.startDateTimeUtc ?? "").localeCompare(b.startDateTimeUtc ?? ""));
  const totalPages = Math.max(1, Math.ceil(visits.length / PAGE_SIZE));
  const current = Math.min(page, totalPages);
  const pageVisits = visits.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">
          {t("visits.express.scheduled")}
          {visits.length > 0 && (
            <span className="ml-2 font-normal text-muted-foreground">({visits.length})</span>
          )}
        </CardTitle>
        <Button
          variant="outline"
          size="sm"
          onClick={() => query.refetch()}
          disabled={query.isFetching}
        >
          <RefreshCw className={`mr-1 h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} />
          {t("visits.refresh")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {query.isLoading ? (
          <Searching />
        ) : query.isError ? (
          <p className="text-sm text-destructive">{(query.error as ArgusApiError).message}</p>
        ) : visits.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("visits.express.scheduledEmpty")}</p>
        ) : (
          <>
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("visits.express.col.visit")}</TableHead>
                    <TableHead className="whitespace-nowrap">
                      {t("visits.express.col.start")}
                    </TableHead>
                    <TableHead className="whitespace-nowrap">
                      {t("visits.express.col.end")}
                    </TableHead>
                    <TableHead className="w-20" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pageVisits.map((v) => (
                    <TableRow key={v.visitEventId}>
                      <TableCell className="font-medium text-foreground">
                        {v.visitEventName || v.visitEventId}
                        {(v.visitors?.length ?? 0) > 1 && (
                          <span className="block text-xs font-normal text-muted-foreground">
                            {v.pending.map(visitorName).join(", ")}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatDate(v.startDateTimeUtc)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {formatDate(v.endDateTimeUtc)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap py-1 text-right">
                        <Button variant="ghost" size="icon" title={t("visits.editVisit")} asChild>
                          <Link to="/visita-express/$id" params={{ id: v.visitEventId }}>
                            <Pencil className="h-4 w-4" />
                          </Link>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          title={t("visits.deleteVisit")}
                          className="text-destructive hover:text-destructive"
                          onClick={() => setToDelete(v)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {totalPages > 1 && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">
                  {t("reportEvents.page", { page: current, total: totalPages })}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage(current - 1)}
                    disabled={current <= 1}
                  >
                    <ChevronLeft className="h-4 w-4" />
                    {t("reportEvents.prev")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage(current + 1)}
                    disabled={current >= totalPages}
                  >
                    {t("reportEvents.next")}
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>

      <AlertDialog open={Boolean(toDelete)} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("visits.confirmDeleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("visits.confirmDeleteDesc", { name: toDelete?.visitEventName || "—" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={del.isPending}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={del.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (toDelete) del.mutate(toDelete.visitEventId);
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
