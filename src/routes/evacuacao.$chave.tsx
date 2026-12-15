import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Clock, Loader2 } from "lucide-react";
import { AmbiguousSiteError, fetchEvacuationPanel } from "@/lib/evacuation-panel";
import { dateLocale, useT } from "@/lib/i18n";

export const Route = createFileRoute("/evacuacao/$chave")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): { cliente?: string } => ({
    cliente:
      typeof search.cliente === "string" && search.cliente.trim()
        ? search.cliente.trim()
        : undefined,
  }),
  head: () => ({ meta: [{ title: "Evacuação — Argus ClearID" }] }),
  component: EvacuationPanelPage,
});

const REFRESH_MS = 120_000;

function EvacuationPanelPage() {
  const { chave } = Route.useParams();
  const { cliente } = Route.useSearch();
  const { t, lang } = useT();
  const locale = dateLocale(lang);

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1_000);
    return () => window.clearInterval(id);
  }, []);

  const panel = useQuery({
    queryKey: ["evacuation-panel", chave, cliente ?? ""],
    queryFn: () => fetchEvacuationPanel(chave, cliente),
    refetchInterval: REFRESH_MS,
    refetchIntervalInBackground: true,
    retry: (failures, error) => !(error instanceof AmbiguousSiteError) && failures < 1,
  });

  const sites = panel.data ?? [];
  const total = sites.reduce((sum, s) => sum + s.inside, 0);
  const number = (n: number) => n.toLocaleString(locale);
  // Mesmo nome de site pode existir em mais de um cliente: aí o cartão diz de qual é.
  const showClient = new Set(sites.map((s) => s.profile)).size > 1;

  return (
    <main className="flex min-h-screen flex-col gap-4 bg-background p-4 text-foreground sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-lg font-semibold">{t("evacPanel.title")}</h1>
        <time
          dateTime={now.toISOString()}
          className="flex items-center gap-1.5 text-sm tabular-nums text-muted-foreground"
        >
          <Clock className="h-4 w-4" aria-hidden="true" />
          {now.toLocaleDateString(locale)} {now.toLocaleTimeString(locale)}
        </time>
      </header>

      {panel.isLoading ? (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          <Loader2 className="h-6 w-6 animate-spin" aria-label={t("evacPanel.loading")} />
        </div>
      ) : panel.error instanceof AmbiguousSiteError ? (
        <Notice>{t("evacPanel.ambiguous")}</Notice>
      ) : panel.isError && !panel.data ? (
        <Notice>{t("evacPanel.error")}</Notice>
      ) : sites.length === 0 ? (
        <Notice>{t("evacPanel.noSite")}</Notice>
      ) : (
        <>
          {panel.isError && (
            <p
              role="alert"
              className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {t("evacPanel.stale", {
                time: new Date(panel.dataUpdatedAt).toLocaleTimeString(locale),
              })}
            </p>
          )}

          <section className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b pb-4">
            <span className="text-6xl font-semibold leading-none tabular-nums sm:text-7xl">
              {number(total)}
            </span>
            <span className="text-base text-muted-foreground">
              {sites.length === 1
                ? t("evacPanel.insideOne", { site: sites[0].siteName })
                : t("evacPanel.insideMany", { count: sites.length })}
            </span>
          </section>

          {sites.length > 1 && (
            <ul className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-3">
              {sites.map((s) => (
                <li key={`${s.profile}:${s.siteName}`} className="rounded-lg bg-muted p-3">
                  <div className="break-words text-sm text-muted-foreground">{s.siteName}</div>
                  {showClient && (
                    <div className="truncate text-xs text-muted-foreground">{s.profile}</div>
                  )}
                  <div className="text-3xl font-semibold tabular-nums">{number(s.inside)}</div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="alert"
      className="flex flex-1 items-center justify-center gap-2 text-center text-muted-foreground"
    >
      <AlertTriangle className="h-5 w-5 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}
