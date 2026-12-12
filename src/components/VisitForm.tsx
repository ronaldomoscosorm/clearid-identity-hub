import { useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { ArrowLeft, Plus, Search, Trash2, X, Loader2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import {
  argusApi,
  ArgusApiError,
  useDefaultSiteId,
  useActiveProfile,
  type VisitVisitor,
  type VisitorRecord,
} from "@/lib/argus-client";
import { supabase } from "@/integrations/supabase/client";
import { useArgusConfig } from "@/lib/argus-env";
import { useUserScope } from "@/lib/user-scope";
import { CredentialsDialog } from "@/components/CredentialsDialog";
import { PhotoCapture } from "@/components/PhotoCapture";
import { dateLocale, useT } from "@/lib/i18n";
import { DateTimeField } from "@/components/DateTimeField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

type Picked = { identityId: string; label: string };
/**
 * Visitante do formulário. O nome é um campo único; só no envio ao ClearID ele
 * é dividido (primeira palavra = firstName, restante = lastName). `recordId` =
 * cadastro do sistema de onde o visitante veio (pesquisa).
 */
type VisitorRow = {
  recordId?: string;
  fullName: string;
  email: string;
  document: string;
  companyId?: string;
  companyName: string;
  photo: Blob | null;
};
const EMPTY_VISITOR: VisitorRow = {
  fullName: "",
  email: "",
  document: "",
  companyName: "",
  photo: null,
};

/** Nome completo → firstName / lastName (exigidos separados pelo ClearID). */
function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] ?? "", lastName: parts.slice(1).join(" ") };
}

/** datetime-local (hora local) → ISO UTC exigido pela API. */
function toUtcIso(local: string): string {
  return new Date(local).toISOString();
}

/** Date → valor de <input type="datetime-local"> (hora local). */
function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Duração padrão da visita: o término é 12h após o início. */
const VISIT_HOURS = 12;

/** Término padrão (hora local) para um início dado. */
function defaultEnd(from: Date): string {
  const d = new Date(from);
  d.setHours(d.getHours() + VISIT_HOURS);
  return toLocalInput(d);
}

/** Nome automático da Visita Express: "Visita" + documento + nome do visitante. */
function expressVisitName(v: VisitorRow): string {
  return ["Visita", v.document.trim(), v.fullName.trim()].filter(Boolean).join(" ");
}

/**
 * Formulário de nova visita. `express` = Visita Express: só agenda, o nome da
 * visita é gerado a partir do primeiro visitante e o solicitante é o anfitrião.
 */
export function VisitForm({ express = false }: { express?: boolean }) {
  const { t } = useT();
  const navigate = useNavigate();
  const defaultSite = useDefaultSiteId();
  // Opção de Configurações: vincular o visitante a uma identidade (habilita foto).
  // Na Visita Express a foto do visitante fica sempre disponível.
  const linkVisitor = Boolean(useArgusConfig().linkVisitorToIdentity) || express;

  // "now" = Fluxo A (cria + check-in); "schedule" = Fluxo B (só agenda).
  const [mode, setMode] = useState<"now" | "schedule">(express ? "schedule" : "now");
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [siteId, setSiteId] = useState<string>(defaultSite ?? "");
  // Nova visita acompanha o site padrão, inclusive quando trocado na topbar.
  useEffect(() => {
    if (defaultSite) setSiteId(defaultSite);
  }, [defaultSite]);
  // Padrão: início = agora, término = agora + 12h (ambos editáveis).
  const [start, setStart] = useState(() => toLocalInput(new Date()));
  const [end, setEnd] = useState(() => defaultEnd(new Date()));
  const [requester, setRequester] = useState<Picked | null>(null);
  const [hosts, setHosts] = useState<Picked[]>([]);
  const [visitors, setVisitors] = useState<VisitorRow[]>([{ ...EMPTY_VISITOR }]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Fluxo A concluído: visitantes com check-in, aguardando a credencial.
  const [checkedIn, setCheckedIn] = useState<VisitVisitor[] | null>(null);

  const visitActiveProfile = useActiveProfile();
  // Empresas do cliente: sugestões do campo "Empresa" do visitante.
  const companiesQuery = useQuery({
    queryKey: ["companies", visitActiveProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("companies")
        .select("id, name")
        .eq("profile", visitActiveProfile)
        .order("name", { ascending: true });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    staleTime: 5 * 60 * 1000,
  });
  const companies = companiesQuery.data ?? [];
  const companyIdByName = (name: string) =>
    companies.find((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase())?.id;
  const updateVisitor = (i: number, patch: Partial<VisitorRow>) =>
    setVisitors((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  // Visitante escolhido na pesquisa: ocupa a primeira linha vazia ou entra no fim.
  const pickRegisteredVisitor = (r: VisitorRecord) => {
    const row: VisitorRow = {
      recordId: r.id,
      fullName: r.fullName,
      email: r.email ?? "",
      document: r.documentNumber ?? "",
      companyId: r.companyId ?? undefined,
      companyName: r.companyName ?? "",
      photo: null,
    };
    setVisitors((p) => {
      if (p.some((x) => x.recordId === r.id)) return p;
      const empty = p.findIndex((x) => !x.fullName.trim() && !x.email.trim() && !x.document.trim());
      if (empty >= 0) return p.map((x, j) => (j === empty ? row : x));
      return [...p, row];
    });
  };
  const visitScope = useUserScope();
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: () => argusApi.listSites(),
    staleTime: 5 * 60 * 1000,
  });

  // O perfil do site define os motivos aceitos: o ClearID rejeita (400) qualquer
  // motivo fora de `visitReasons`.
  const profilesQuery = useQuery({
    queryKey: ["visit-profiles", siteId],
    queryFn: () => argusApi.listVisitProfiles(siteId),
    enabled: Boolean(siteId),
    staleTime: 5 * 60 * 1000,
  });
  // A lista já vem filtrada pelo site; o ClearID nem sempre devolve `siteId` em cada perfil.
  const siteProfiles = (profilesQuery.data ?? []).filter((p) => !p.siteId || p.siteId === siteId);
  // Prefere o perfil que permite visita planejada (o "Default profile" do
  // ClearID costuma vir com plannedVisitAllowed=false e só o motivo "Business");
  // entre eles, o padrão. Sem nenhum, cai no padrão/primeiro da lista.
  const plannedProfiles = siteProfiles.filter((p) => p.plannedVisitAllowed === true);
  const profile =
    plannedProfiles.find((p) => p.isDefault) ??
    plannedProfiles[0] ??
    siteProfiles.find((p) => p.isDefault) ??
    siteProfiles[0];
  const reasons = profile?.plannedVisitSettings?.visitReasons ?? [];
  // Ao trocar de site/perfil, descarta o motivo que não existe na nova lista.
  const reasonsKey = reasons.join("|");
  useEffect(() => {
    if (reasons.length > 0 && reason && !reasons.includes(reason)) setReason("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reasonsKey]);

  const validate = () => {
    const e: Record<string, string> = {};
    if (!express && !name.trim()) e.name = t("visits.validation.required");
    if (!reason.trim()) e.reason = t("visits.validation.required");
    if (!siteId) e.siteId = t("visits.validation.required");
    if (!start) e.start = t("visits.validation.required");
    if (!end) e.end = t("visits.validation.required");
    if (start && end && new Date(end) <= new Date(start))
      e.end = t("visits.validation.endAfterStart");
    if (!express && !requester) e.requester = t("visits.validation.required");
    if (hosts.length === 0) {
      e.hosts = t(express ? "visits.validation.required" : "visits.validation.atLeastOneHost");
    }
    if (!visitors.some((v) => v.fullName.trim()))
      e.visitors = t("visits.validation.atLeastOneVisitor");
    // Para ter foto, o visitante vira uma identidade (2b) — exige nome e e-mail.
    visitors.forEach((v, i) => {
      if (v.photo && (!v.fullName.trim() || !v.email.trim())) {
        e[`visitor_${i}`] = t("visits.validation.photoNeedsIdentity");
      }
    });
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  // 2b: como a API não tem foto de visitante, quando há foto criamos (ou
  // reaproveitamos por e-mail) uma identidade e subimos a foto nela; o visitante
  // fica vinculado a essa identidade (identityId). Devolve o id ou null.
  const resolveVisitorIdentity = async (v: VisitorRow): Promise<string | null> => {
    if (!v.photo) return null;
    const email = v.email.trim();
    const existing = email ? await argusApi.findIdentitiesByEmail(email) : [];
    let id: string;
    if (existing.length) {
      id = existing[0].identityId;
    } else {
      const { firstName, lastName } = splitName(v.fullName);
      const created = await argusApi.createIdentity({
        externalId: "",
        firstName,
        lastName,
        email,
        status: "Active",
        identityType: "Visitor", // identidade criada pela visita nasce como Visitor
        workerTypeCode: "Terceiros", // visitante
        siteId,
      });
      id = created.identityId;
    }
    await argusApi.uploadIdentityPicture(id, v.photo);
    // Sincroniza a identidade do visitante (best-effort; não bloqueia a visita).
    try {
      await argusApi.synchronizeIdentities([id], siteId);
    } catch {
      /* falha de sincronização não impede o visitante de entrar */
    }
    return id;
  };

  const create = useMutation({
    mutationFn: async () => {
      const warnings: string[] = [];
      const rows = visitors.filter((v) => v.fullName.trim());
      // identityId resolvido por visitante (foto) — reaproveitado no cadastro.
      const identityIds: (string | null)[] = [];
      const builtVisitors = await Promise.all(
        rows.map(async (v, idx) => {
          let identityId: string | null = null;
          if (v.photo) {
            try {
              identityId = await resolveVisitorIdentity(v);
            } catch (e) {
              // Falha ao criar identidade/subir foto não bloqueia a visita:
              // o visitante entra como avulso (sem foto) e avisamos.
              warnings.push(`${v.fullName.trim()}: ${(e as Error).message}`);
            }
          }
          identityIds[idx] = identityId;
          const { firstName, lastName } = splitName(v.fullName);
          return {
            firstName,
            lastName: lastName || null,
            email: v.email.trim() || null,
            ...(identityId ? { identityId } : {}),
          };
        }),
      );

      const visit = await argusApi.createVisit({
        visitEventName: express ? expressVisitName(rows[0]) : name.trim(),
        startDateTimeUtc: toUtcIso(start),
        endDateTimeUtc: toUtcIso(end),
        reason: reason.trim(),
        siteId,
        // Visita Express: o solicitante é o próprio anfitrião.
        requesterId: (express ? hosts[0] : requester!).identityId,
        visitProfileId: profile?.visitProfileId ?? null,
        // "Criar e receber agora" → type=Planned + check-in + credencial.
        // "Apenas agendar" → sem type: só cria (sem check-in, sem credencial).
        ...(mode === "now" ? { type: "Planned" } : {}),
        hosts: hosts.map((h) => ({ identityId: h.identityId })),
        visitors: builtVisitors,
      });

      // Cadastro do sistema: grava/atualiza os visitantes para pesquisas futuras.
      // Falha aqui não desfaz a visita já criada no ClearID — só avisa.
      try {
        await argusApi.upsertVisitors(
          rows.map((v, idx) => ({
            id: v.recordId ?? null,
            fullName: v.fullName.trim(),
            email: v.email.trim() || null,
            documentNumber: v.document.trim() || null,
            companyId: v.companyId ?? null,
            companyName: v.companyName.trim() || null,
            identityId: identityIds[idx] ?? null,
          })),
        );
      } catch (e) {
        toast.warning(t("visits.registryFailed", { message: (e as Error).message }));
      }

      if (warnings.length) {
        toast.warning(t("visits.photoIssues"), {
          description: warnings.join("; "),
          duration: 12000,
        });
      }

      if (mode === "schedule") return { visit, visitors: [] as VisitVisitor[] };

      // Fluxo A: busca os visitorId gerados e faz o check-in em lote.
      const vs = await argusApi.listVisitVisitors(visit.visitEventId);
      const ids = vs.map((v) => v.visitorId).filter(Boolean);
      if (ids.length) await argusApi.checkInVisitors(visit.visitEventId, ids);
      // Relê para trazer o identityId/estado já atualizados (necessário p/ credencial).
      const after = await argusApi.listVisitVisitors(visit.visitEventId);
      return { visit, visitors: after };
    },
    onSuccess: ({ visitors: vs }) => {
      if (express) {
        // Fica na tela, pronta para o próximo visitante (mantém anfitrião, motivo e site).
        toast.success(t("visits.createdScheduled"));
        setVisitors([{ ...EMPTY_VISITOR }]);
        const now = new Date();
        setStart(toLocalInput(now));
        setEnd(defaultEnd(now));
        setErrors({});
        return;
      }
      if (mode === "schedule") {
        toast.success(t("visits.createdScheduled"));
        navigate({ to: "/visitas" });
        return;
      }
      // Fluxo A: fica na tela para atribuir a credencial de cada visitante.
      toast.success(t("visits.createdCheckedIn", { n: vs.length }));
      setCheckedIn(vs);
    },
    onError: (e) => {
      const err = e as ArgusApiError;
      // Watchlist / aprovação pendente / validação vêm aqui.
      toast.error(err.message, {
        description: err.traceId ? `TraceId: ${err.traceId}` : undefined,
        duration: 12000,
      });
    },
  });

  const submit = () => {
    if (!validate()) return;
    create.mutate();
  };

  // Passo de credencial do Fluxo A: visita criada + check-in feito.
  if (checkedIn) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("visits.credentialStep")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("visits.credentialStepHint")}</p>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("visits.visitors")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {checkedIn.map((v) => (
              <div key={v.visitorId} className="flex items-center gap-2 rounded border p-2 text-sm">
                <span className="flex-1">
                  {[v.firstName, v.lastName].filter(Boolean).join(" ") || "—"}
                </span>
                <Badge>{t("visits.state.checkedIn")}</Badge>
                {v.identityId ? (
                  <CredentialsDialog identityId={v.identityId} />
                ) : (
                  // Sem identityId a API não permite atribuir credencial.
                  <span className="text-xs text-muted-foreground">
                    {t("visits.noIdentityForCredential")}
                  </span>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
        <div className="flex justify-end">
          <Button onClick={() => navigate({ to: "/visitas" })}>{t("visits.finish")}</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {express ? (
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("visits.express.title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("visits.express.subtitle")}</p>
        </div>
      ) : (
        <div>
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to="/visitas">
              <ArrowLeft className="mr-1 h-4 w-4" /> {t("visits.back")}
            </Link>
          </Button>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground">
            {t("visits.newVisit")}
          </h1>
        </div>
      )}

      {/* Seletor de modo (Fluxo A x Fluxo B) — a Visita Express só agenda. */}
      {!express && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("visits.mode")}</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 sm:flex-row">
            <button
              type="button"
              onClick={() => setMode("now")}
              className={cn(
                "flex-1 rounded-md border p-3 text-left text-sm",
                mode === "now"
                  ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                  : "hover:bg-muted",
              )}
            >
              <p className="font-medium text-foreground">{t("visits.modeNow")}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("visits.modeNowHint")}</p>
            </button>
            <button
              type="button"
              onClick={() => setMode("schedule")}
              className={cn(
                "flex-1 rounded-md border p-3 text-left text-sm",
                mode === "schedule"
                  ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                  : "hover:bg-muted",
              )}
            >
              <p className="font-medium text-foreground">{t("visits.modeSchedule")}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t("visits.modeScheduleHint")}</p>
            </button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("visits.details")}</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {!express && (
            <Field label={t("visits.name")} error={errors.name}>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          )}
          <Field label={t("visits.reason")} error={errors.reason}>
            {reasons.length > 0 ? (
              <Select value={reason} onValueChange={setReason}>
                <SelectTrigger>
                  <SelectValue placeholder={t("visits.selectReason")} />
                </SelectTrigger>
                <SelectContent>
                  {reasons.map((r) => (
                    <SelectItem key={r} value={r}>
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              // Perfil sem motivos configurados: cai para texto livre.
              <Input value={reason} onChange={(e) => setReason(e.target.value)} />
            )}
          </Field>
          <Field label={t("visits.site")} error={errors.siteId}>
            <Select value={siteId} onValueChange={setSiteId}>
              <SelectTrigger>
                <SelectValue placeholder={t("visits.selectSite")} />
              </SelectTrigger>
              <SelectContent>
                {visitScope.filterSites(sitesQuery.data ?? [], visitActiveProfile).map((s) => (
                  <SelectItem key={s.siteId} value={s.siteId}>
                    {s.name ?? s.siteId}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {!express && <div />}
          <Field label={t("visits.start")} error={errors.start}>
            <DateTimeField
              value={start}
              onChange={(v) => {
                setStart(v);
                // Término padrão: 12h após o início (continua editável).
                if (v) setEnd(defaultEnd(new Date(v)));
              }}
            />
          </Field>
          <Field label={t("visits.end")} error={errors.end}>
            <DateTimeField value={end} onChange={setEnd} />
            <p className="text-xs text-muted-foreground">{t("visits.endHint")}</p>
          </Field>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("visits.people")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {express ? (
            <Field label={t("visits.host")} error={errors.hosts}>
              {hosts[0] ? (
                <Chip label={hosts[0].label} onRemove={() => setHosts([])} />
              ) : (
                <IdentityPicker allowAllSites onPick={(p) => setHosts([p])} />
              )}
            </Field>
          ) : (
            <>
              <Field label={t("visits.requester")} error={errors.requester}>
                {requester ? (
                  <Chip label={requester.label} onRemove={() => setRequester(null)} />
                ) : (
                  <IdentityPicker onPick={(p) => setRequester(p)} />
                )}
              </Field>

              <Field label={t("visits.hosts")} error={errors.hosts}>
                <div className="space-y-2">
                  {hosts.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {hosts.map((h) => (
                        <Chip
                          key={h.identityId}
                          label={h.label}
                          onRemove={() =>
                            setHosts((prev) => prev.filter((x) => x.identityId !== h.identityId))
                          }
                        />
                      ))}
                    </div>
                  )}
                  <IdentityPicker
                    onPick={(p) =>
                      setHosts((prev) =>
                        prev.some((x) => x.identityId === p.identityId) ? prev : [...prev, p],
                      )
                    }
                  />
                </div>
              </Field>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle className="text-base">{t("visits.visitors")}</CardTitle>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setVisitors((p) => [...p, { ...EMPTY_VISITOR }])}
          >
            <Plus className="mr-1 h-4 w-4" /> {t("visits.addVisitor")}
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <VisitorSearch onPick={pickRegisteredVisitor} />
          <datalist id="visit-companies">
            {companies.map((c) => (
              <option key={c.id} value={c.name} />
            ))}
          </datalist>
          {visitors.map((v, i) => (
            <div key={i} className="space-y-2 rounded-md border p-3">
              {v.recordId && (
                <Badge variant="outline" className="gap-1 text-[11px]">
                  <UserCheck className="h-3 w-3" /> {t("visits.searchVisitor.registered")}
                </Badge>
              )}
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[1.6fr_1.4fr_1fr_1.2fr_auto]">
                <Input
                  aria-label={t("visits.fullName")}
                  placeholder={t("visits.fullName")}
                  value={v.fullName}
                  onChange={(e) => updateVisitor(i, { fullName: e.target.value })}
                />
                <Input
                  type="email"
                  aria-label={t("common.email")}
                  placeholder={t("common.email")}
                  value={v.email}
                  onChange={(e) => updateVisitor(i, { email: e.target.value })}
                />
                <Input
                  aria-label={t("visits.document")}
                  placeholder={t("visits.document")}
                  value={v.document}
                  onChange={(e) => updateVisitor(i, { document: e.target.value })}
                />
                <Input
                  list="visit-companies"
                  aria-label={t("visits.company")}
                  placeholder={t("visits.company")}
                  value={v.companyName}
                  onChange={(e) =>
                    updateVisitor(i, {
                      companyName: e.target.value,
                      companyId: companyIdByName(e.target.value),
                    })
                  }
                />
                <Button
                  variant="ghost"
                  size="icon"
                  className="text-destructive hover:text-destructive"
                  disabled={visitors.length === 1}
                  onClick={() => setVisitors((p) => p.filter((_, j) => j !== i))}
                  aria-label={t("common.delete")}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {linkVisitor && (
                <>
                  <PhotoCapture
                    value={v.photo}
                    onChange={(blob) => updateVisitor(i, { photo: blob })}
                  />
                  <p className="text-xs text-muted-foreground">{t("visits.photoHint")}</p>
                </>
              )}
              {errors[`visitor_${i}`] && (
                <p className="text-xs text-destructive">{errors[`visitor_${i}`]}</p>
              )}
            </div>
          ))}
          {errors.visitors && <p className="text-xs text-destructive">{errors.visitors}</p>}
        </CardContent>
      </Card>

      <div className="flex justify-end gap-2">
        {!express && (
          <Button variant="outline" onClick={() => navigate({ to: "/visitas" })}>
            {t("common.cancel")}
          </Button>
        )}
        <Button onClick={submit} disabled={create.isPending}>
          {create.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          {mode === "now" ? t("visits.createAndCheckIn") : t("visits.schedule")}
        </Button>
      </div>
    </div>
  );
}

/** Pesquisa visitantes já cadastrados (nome, e-mail ou documento) e devolve o escolhido. */
function VisitorSearch({ onPick }: { onPick: (r: VisitorRecord) => void }) {
  const { t } = useT();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const h = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(h);
  }, [q]);
  const query = useQuery({
    queryKey: ["visitors-search", term],
    queryFn: () => argusApi.searchVisitors(term, 10),
    enabled: term.length >= 2,
    retry: false,
  });
  const results = query.data ?? [];

  return (
    <div className="space-y-2 rounded-md border border-dashed p-3">
      <Label htmlFor="visitor-search" className="text-xs text-muted-foreground">
        {t("visits.searchVisitor.label")}
      </Label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="visitor-search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("visits.searchVisitor.placeholder")}
          className="pl-8"
        />
        {query.isFetching && (
          <Loader2 className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
        )}
      </div>
      {term.length >= 2 &&
        !query.isFetching &&
        (query.isError ? (
          <p className="text-xs text-destructive">{(query.error as Error).message}</p>
        ) : results.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("visits.searchVisitor.empty")}</p>
        ) : (
          <div className="max-h-64 divide-y overflow-auto rounded-md border">
            {results.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  onPick(r);
                  setQ("");
                  setTerm("");
                }}
                className="flex w-full items-start gap-3 px-3 py-2 text-left text-sm hover:bg-muted"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{r.fullName}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[r.documentNumber, r.email, r.companyName].filter(Boolean).join(" · ") || "—"}
                  </span>
                </span>
                {r.lastVisitAt && (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t("visits.searchVisitor.lastVisit", {
                      date: new Date(r.lastVisitAt).toLocaleDateString(dateLocale()),
                    })}
                  </span>
                )}
              </button>
            ))}
          </div>
        ))}
    </div>
  );
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      {children}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function Chip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <Badge variant="secondary" className="gap-1">
      {label}
      <button type="button" onClick={onRemove} className="ml-1">
        <X className="h-3 w-3" />
      </button>
    </Badge>
  );
}

/**
 * Busca identidades e devolve a escolhida (para requester/host).
 * `allowAllSites` exibe a opção de pesquisar em todos os sites.
 */
function IdentityPicker({
  onPick,
  allowAllSites = false,
}: {
  onPick: (p: Picked) => void;
  allowAllSites?: boolean;
}) {
  const { t } = useT();
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  const [allSites, setAllSites] = useState(false);

  const query = useQuery({
    queryKey: ["identity-picker", applied, allSites],
    queryFn: () => argusApi.listIdentities({ query: applied, take: 10, allSites }),
    enabled: applied.length > 0,
    retry: false,
  });

  const results = query.data?.items ?? [];

  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              setApplied(q.trim());
            }
          }}
          placeholder={t("visits.searchIdentity")}
        />
        <Button type="button" variant="outline" size="icon" onClick={() => setApplied(q.trim())}>
          <Search className="h-4 w-4" />
        </Button>
      </div>
      {allowAllSites && (
        <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <Checkbox checked={allSites} onCheckedChange={(v) => setAllSites(!!v)} />
          <span>{t("rules.searchAllSites")}</span>
        </label>
      )}
      {applied && (
        <div className="max-h-40 overflow-y-auto rounded-md border">
          {query.isFetching ? (
            <p className="p-2 text-sm text-muted-foreground">{t("common.loading")}</p>
          ) : results.length === 0 ? (
            <p className="p-2 text-sm text-muted-foreground">{t("visits.noIdentityFound")}</p>
          ) : (
            results.map((i) => {
              const label = `${i.firstName} ${i.lastName}`.trim();
              return (
                <button
                  key={i.identityId}
                  type="button"
                  onClick={() => {
                    onPick({ identityId: i.identityId, label });
                    setQ("");
                    setApplied("");
                  }}
                  className="flex w-full items-center justify-between gap-2 p-2 text-left text-sm hover:bg-muted"
                >
                  <span>{label}</span>
                  <span className="text-xs text-muted-foreground">{i.email ?? ""}</span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
