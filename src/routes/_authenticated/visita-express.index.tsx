import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Pencil, RefreshCw } from "lucide-react";
import { argusApi, type ArgusApiError } from "@/lib/argus-client";
import { VisitForm } from "@/components/VisitForm";
import { dateLocale, useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export const Route = createFileRoute("/_authenticated/visita-express/")({
  head: () => ({ meta: [{ title: "Visita Express — Argus ClearID" }] }),
  component: VisitaExpressPage,
});

function VisitaExpressPage() {
  return (
    <div className="space-y-6">
      <VisitForm express />
      <ScheduledVisits />
    </div>
  );
}

function formatDate(iso?: string | null) {
  if (!iso) return "—";
  // Datas do ClearID são UTC e podem vir sem o sufixo de fuso.
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);
  return isNaN(d.getTime())
    ? iso
    : d.toLocaleString(dateLocale(), { dateStyle: "short", timeStyle: "short" });
}

/** Visitas ainda não encerradas do site, para alterar sem sair da Visita Express. */
function ScheduledVisits() {
  const { t } = useT();
  const query = useQuery({
    queryKey: ["visits", "express-scheduled"],
    queryFn: () => argusApi.listVisits({ futureOnly: true, take: 50 }),
    retry: false,
  });
  const visits = (query.data ?? [])
    .slice()
    .sort((a, b) => (a.startDateTimeUtc ?? "").localeCompare(b.startDateTimeUtc ?? ""));

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <CardTitle className="text-base">{t("visits.express.scheduled")}</CardTitle>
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
      <CardContent>
        {query.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : query.isError ? (
          <p className="text-sm text-destructive">{(query.error as ArgusApiError).message}</p>
        ) : visits.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("visits.express.scheduledEmpty")}</p>
        ) : (
          <div className="divide-y rounded-md border">
            {visits.map((v) => (
              <div key={v.visitEventId} className="flex items-center gap-3 px-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-foreground">
                    {v.visitEventName || v.visitEventId}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {formatDate(v.startDateTimeUtc)} – {formatDate(v.endDateTimeUtc)}
                  </p>
                </div>
                <Button variant="ghost" size="icon" title={t("visits.editVisit")} asChild>
                  <Link to="/visita-express/$id" params={{ id: v.visitEventId }}>
                    <Pencil className="h-4 w-4" />
                  </Link>
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
