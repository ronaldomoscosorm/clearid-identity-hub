import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Power, PowerOff } from "lucide-react";
import { toast } from "sonner";
import { argusApi, ArgusApiError, useActiveProfile, useDefaultSiteId } from "@/lib/argus-client";
import { ensureRuleOnSave } from "@/lib/default-rule";
import { clearIdToFormValues, serializeCustomFieldsForPatch } from "@/lib/argus-client";
import {
  saveIdentityCustomFields,
  loadIdentityCustomFields,
  saveIdentityWorkerType,
  type SiteFieldValue,
} from "@/lib/supabase-mirror";
import { dateLocale, useT } from "@/lib/i18n";
import {
  AccessExpirationLine,
  AccessExpiredBadge,
  accessExpirationOf,
} from "@/components/AccessExpiration";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { IdentityForm } from "@/components/IdentityForm";
import { IdentityPicturePanel } from "@/components/IdentityPicturePanel";
import { CredentialsDialog } from "@/components/CredentialsDialog";
import { Card, CardContent } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

export const Route = createFileRoute("/_authenticated/terceirizados/$id")({
  head: () => ({ meta: [{ title: "Terceirizado — Argus ClearID" }] }),
  component: IdentityDetail,
});

function IdentityDetail() {
  const { t } = useT();
  const { id } = Route.useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const activeProfile = useActiveProfile();
  const siteId = useDefaultSiteId();

  const query = useQuery({
    queryKey: ["identity", siteId, id],
    queryFn: () => argusApi.getIdentity(id),
    retry: false,
  });
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: () => argusApi.listSites(),
    staleTime: 5 * 60 * 1000,
  });
  const credentialsQuery = useQuery({
    queryKey: ["credentials", id],
    queryFn: () => argusApi.listCredentials(id),
  });
  // Valores dos campos personalizados no Supabase (inclui storage='supabase').
  const cfValuesQuery = useQuery({
    queryKey: ["identity-cf-values", id],
    queryFn: () => loadIdentityCustomFields(id),
    enabled: Boolean(id),
  });

  // Site conforme o ClearID (sem cair no site padrão): se não houver, indefinido.
  const identitySiteId = query.data
    ? ((query.data as unknown as { siteId?: string }).siteId ??
        (query.data.companyData as { siteId?: string } | null | undefined)?.siteId ??
        (query.data.systemData as { siteId?: string } | null | undefined)?.siteId ??
        undefined)
    : undefined;
  // Escopo para sincronização: site do registro ou, na falta, o padrão.
  const scopeSiteId = identitySiteId ?? siteId ?? undefined;
  const siteName = identitySiteId
    ? sitesQuery.data?.find((s) => s.siteId === identitySiteId)?.name
    : undefined;

  const update = useMutation({
    mutationFn: async (vars: {
      data: Parameters<typeof argusApi.updateIdentity>[1];
      siteFieldValues: SiteFieldValue[];
      workerTypeId: string | null;
    }) => {
      const { data, siteFieldValues, workerTypeId } = vars;
      // 1) Grava dados gerais (nome/e-mail/status) via PUT — sem custom fields.
      const { customFields, ...general } = data;
      await argusApi.updateIdentity(id, { ...general, customFields: undefined });
      // 1b) Tipo de trabalhador exato (Supabase) — fonte do tipo; sem isso a próxima
      // edição abria sem seleção.
      await saveIdentityWorkerType(id, workerTypeId);
      // 2) Grava campos personalizados via PATCH dedicado.
      if (customFields) {
        const defs = (await argusApi.listCustomFields()).filter(
          (f) => !f.isDeleted && f.customFieldName.startsWith("Vylor_"),
        );
        const patch = serializeCustomFieldsForPatch(
          defs,
          customFields,
          query.data?.systemData?.customFields ?? null,
        );
        if (patch.length > 0) {
          await argusApi.patchIdentityCustomFields(id, patch);
        }
      }
      // 3) Espelha os valores no Supabase (inclui campos storage='supabase').
      await saveIdentityCustomFields(id, siteFieldValues);
    },
    onSuccess: async (_r, vars) => {
      // Regra padrão: pessoa sem regra recebe a do site dela ao salvar a ficha.
      try {
        const personSiteId = vars.data.siteId ?? identitySiteId;
        const rule = await ensureRuleOnSave(
          qc,
          activeProfile,
          id,
          personSiteId,
          sitesQuery.data?.find((s) => s.siteId === personSiteId)?.name,
        );
        if (rule.assigned) {
          toast.success(t("defaultRule.toast.assigned", { rule: rule.ruleName ?? "" }));
        } else if (rule.missing) {
          toast.warning(t("defaultRule.toast.missing"));
        }
      } catch (e) {
        toast.warning(t("defaultRule.toast.fail", { error: (e as Error).message }));
      }
      // Sincroniza a identidade com os sistemas integrados (best-effort).
      try {
        await argusApi.synchronizeIdentities([id], scopeSiteId);
        toast.success(t("contractorDetail.toast.updated"));
      } catch (e) {
        toast.warning(t("contractorDetail.toast.updatedNoSync"), {
          description: (e as Error).message,
        });
      }
      qc.invalidateQueries({ queryKey: ["identities"] });
      qc.invalidateQueries({ queryKey: ["identity", siteId, id] });
      qc.invalidateQueries({ queryKey: ["identity-cf-values", id] });
    },
    onError: (e) => {
      const err = e as ArgusApiError;
      toast.error(err.message, { description: err.traceId ? `TraceId: ${err.traceId}` : undefined });
    },
  });

  const deactivate = useMutation({
    mutationFn: () => argusApi.deactivateIdentity(id),
    onSuccess: () => {
      toast.success(t("contractorDetail.toast.deactivated"));
      qc.invalidateQueries({ queryKey: ["identities"] });
      qc.invalidateQueries({ queryKey: ["identity", siteId, id] });
    },
    onError: (e) => {
      const err = e as ArgusApiError;
      toast.error(err.message, { description: err.traceId ? `TraceId: ${err.traceId}` : undefined });
    },
  });

  const activate = useMutation({
    mutationFn: () => argusApi.activateIdentity(id),
    onSuccess: () => {
      toast.success(t("contractorDetail.toast.activated"));
      qc.invalidateQueries({ queryKey: ["identities"] });
      qc.invalidateQueries({ queryKey: ["identity", siteId, id] });
    },
    onError: (e) => {
      const err = e as ArgusApiError;
      toast.error(err.message, { description: err.traceId ? `TraceId: ${err.traceId}` : undefined });
    },
  });

  const isActive = String(query.data?.status ?? "").toLowerCase() === "active";
  const accessExpiration = accessExpirationOf(query.data);
  const activationDate = (() => {
    const creds = credentialsQuery.data ?? [];
    const dates = creds
      .map((c) => c.activationDateUtc)
      .filter((d): d is string => !!d)
      .map((d) => new Date(d).getTime())
      .filter((t) => !Number.isNaN(t));
    if (dates.length === 0) return null;
    return new Date(Math.min(...dates)).toISOString();
  })();
  const fmtDate = (v?: string | null) => {
    if (!v) return "—";
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return v;
    return d.toLocaleDateString(dateLocale());
  };

  return (
    <div className="space-y-6">
      <div>
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to="/terceirizados">
            <ArrowLeft className="mr-1 h-4 w-4" /> {t("contractorDetail.back")}
          </Link>
        </Button>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground">
          {query.data ? `${query.data.firstName} ${query.data.lastName}` : t("contractorDetail.identity")}
        </h1>
        <p className="mt-1 font-mono text-xs text-muted-foreground">{id}</p>
        {identitySiteId && (
          <p className="mt-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{t("contractorDetail.siteLabel")}</span>{" "}
            <span>{siteName ?? "—"}</span>{" "}
            <span className="font-mono text-[10px] opacity-70">({identitySiteId})</span>
          </p>
        )}
        {activationDate && (
          <p className="mt-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{t("contractorDetail.activationDateLabel")}</span>{" "}
            <span>{fmtDate(activationDate)}</span>
          </p>
        )}
        {query.data && <AccessExpirationLine identity={query.data} syncSiteId={scopeSiteId} />}
      </div>

      {query.isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : query.isError ? (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {(query.error as Error).message}
        </div>
      ) : query.data && !cfValuesQuery.isFetched ? (
        <div className="space-y-4">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      ) : query.data ? (
        <>
          <Card>
            <CardContent className="p-4">
              <IdentityPicturePanel identityId={id} />
            </CardContent>
          </Card>
          <IdentityForm
          mode="edit"
          showCustomFields
          initial={{
            ...clearIdToFormValues(query.data),
            // ClearID manda nos campos em que tem valor; o Supabase completa (mesma
            // regra da tela de identities).
            customFields: {
              ...(cfValuesQuery.data ?? {}),
              ...Object.fromEntries(
                Object.entries(clearIdToFormValues(query.data).customFields ?? {}).filter(([, v]) => {
                  const sv = String(v ?? "").trim();
                  return sv !== "" && !sv.startsWith("0001-") && !sv.startsWith("1900-01-01") && !sv.startsWith("1970-01-01");
                }),
              ),
            },
          }}
          submitting={update.isPending}
          onSubmit={(data, siteFieldValues, _companyId, workerTypeId) => {
            const original = query.data!;
            // ClearID PUT é um replace completo. Preservamos os campos que
            // não estão no formulário para evitar 400 (Falha ao atualizar
            // identidade no ClearID).
            update.mutate({
              data: {
                ...data,
                // ClearID v4 exige eTag e dados aninhados no PUT. Preservamos
                // tudo que não está no formulário para não perder dados.
                identityType: (original.identityType ?? "employee").toLowerCase(),
                eTag: original.eTag,
                description: original.description ?? undefined,
                countryCode: original.countryCode ?? undefined,
                culture: original.culture ?? undefined,
                middleName: original.middleName ?? undefined,
                displayName: original.displayName ?? undefined,
                privateData: original.privateData ?? undefined,
                companyData: original.companyData ?? undefined,
                systemData: original.systemData ?? undefined,
              },
              siteFieldValues,
              workerTypeId,
            });
          }}
          onCancel={() => navigate({ to: "/terceirizados" })}
          statusBadge={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <AccessExpiredBadge expiration={accessExpiration} />
            <span
              aria-label={isActive ? t("contractorDetail.active") : t("contractorDetail.inactive")}
              title={isActive ? t("contractorDetail.active") : t("contractorDetail.inactive")}
              className={`inline-flex items-center gap-1.5 rounded-full border-2 px-2.5 py-1 text-xs font-bold uppercase tracking-wide shadow-sm sm:gap-2 sm:px-3.5 sm:py-1.5 sm:text-sm ${
                isActive
                  ? "border-green-700 bg-green-600 text-white dark:border-green-400 dark:bg-green-500"
                  : "border-red-700 bg-red-600 text-white dark:border-red-400 dark:bg-red-500"
              }`}
            >
              <span
                className={`inline-block h-2 w-2 rounded-full bg-white ring-2 ring-white/40 sm:h-2.5 sm:w-2.5 ${
                  isActive ? "animate-pulse" : ""
                }`}
              />
              {isActive ? t("contractorDetail.active") : t("contractorDetail.inactive")}
            </span>
            </div>
          }
          extraActions={
            <>
              <CredentialsDialog identityId={id} />
              <AlertDialog>
              <AlertDialogTrigger asChild>
                {isActive ? (
                  <Button type="button" variant="destructive">
                    <PowerOff className="mr-1 h-4 w-4" /> {t("contractorDetail.deactivate")}
                  </Button>
                ) : (
                  <Button type="button" variant="secondary">
                    <Power className="mr-1 h-4 w-4" /> {t("contractorDetail.activate")}
                  </Button>
                )}
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>
                    {isActive
                      ? t("contractorDetail.deactivateConfirmTitle")
                      : t("contractorDetail.activateConfirmTitle")}
                  </AlertDialogTitle>
                  <AlertDialogDescription>
                    {isActive
                      ? t("contractorDetail.deactivateConfirmDesc")
                      : t("contractorDetail.activateConfirmDesc")}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                  <AlertDialogAction
                    onClick={() => (isActive ? deactivate.mutate() : activate.mutate())}
                  >
                    {isActive ? t("contractorDetail.deactivate") : t("contractorDetail.activate")}
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
              </AlertDialog>
            </>
          }
          />
        </>
      ) : null}
    </div>
  );
}