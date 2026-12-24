import { useNavigate, Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Hourglass, Plus, Search, Trash2, X, Loader2, UserCheck } from "lucide-react";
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
import { useClientSettings } from "@/lib/client-settings";
import { useUserScope } from "@/lib/user-scope";
import { CredentialsDialog } from "@/components/CredentialsDialog";
import { SearchIcon, Searching } from "@/components/Searching";
import { PhotoCapture } from "@/components/PhotoCapture";
import { IdentityThumb } from "@/components/IdentityThumb";
import { dateLocale, useT } from "@/lib/i18n";
import { DateTimeField } from "@/components/DateTimeField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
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
  /** Visitante já existente na visita em edição (id no ClearID). */
  visitorId?: string;
  identityId?: string | null;
  registrationCode?: string | null;
  recordId?: string;
  /** Identidade do cadastro do sistema (nem sempre vinculada à visita). */
  registeredIdentityId?: string | null;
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

const sameId = (a?: string | null, b?: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * Recusa do ClearID ao alterar visita com início próximo ou já passado. A mensagem cita
 * também o status atual; com status fora de Approved/WaitingForApprovals (cancelada,
 * encerrada) a visita não deve ser recriada.
 */
function isClearIdEditLocked(message: string): boolean {
  if (!/start date is too close/i.test(message)) return false;
  const status = /The status (\w+) is not in/i.exec(message)?.[1];
  return !status || /^(Approved|WaitingForApprovals)$/i.test(status);
}

/** Datas do ClearID são UTC e podem vir sem o sufixo de fuso. */
function parseUtc(value?: string | null): Date | null {
  if (!value) return null;
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return isNaN(d.getTime()) ? null : d;
}

/** Visita existente carregada para edição. */
type VisitInitial = {
  visitEventId: string;
  eTag: string | null;
  name: string;
  reason: string;
  siteId: string;
  /** Áreas da visita (o ClearID não permite trocá-las depois de criada). */
  locationIds: string[];
  /** Algum visitante já fez check-in. */
  checkedIn: boolean;
  start: string;
  end: string;
  requester: Picked | null;
  hosts: Picked[];
  visitors: VisitorRow[];
};

/**
 * Carrega a visita para edição. O ClearID guarda só nome/e-mail do visitante e
 * o id dos anfitriões: os nomes vêm das identidades e o documento/empresa, do
 * cadastro de visitantes do sistema (quando localizado por e-mail ou nome).
 */
async function loadVisitInitial(visitEventId: string): Promise<VisitInitial> {
  const [visit, visitVisitors] = await Promise.all([
    argusApi.getVisit(visitEventId),
    argusApi.listVisitVisitors(visitEventId),
  ]);

  const hostIds = (visit.hosts ?? []).map((h) => h.identityId).filter(Boolean);
  const identityIds = [...new Set([visit.requesterId, ...hostIds].filter(Boolean) as string[])];
  const labels = new Map<string, string>();
  await Promise.all(
    identityIds.map(async (id) => {
      try {
        const i = await argusApi.getIdentity(id);
        const label = `${i.firstName ?? ""} ${i.lastName ?? ""}`.trim();
        if (label) labels.set(id, label);
      } catch {
        /* sem acesso à identidade: exibe o id */
      }
    }),
  );
  const picked = (id: string, fallback?: string | null): Picked => ({
    identityId: id,
    label: labels.get(id) ?? fallback ?? id,
  });

  const visitors = await Promise.all(
    visitVisitors.map(async (v): Promise<VisitorRow> => {
      const fullName = [v.firstName, v.lastName].filter(Boolean).join(" ").trim();
      const email = (v.email ?? "").trim();
      const row: VisitorRow = {
        ...EMPTY_VISITOR,
        visitorId: v.visitorId,
        identityId: v.identityId ?? null,
        registrationCode: v.registrationCode ?? null,
        fullName,
        email,
      };
      try {
        const found = await argusApi.searchVisitors(email || fullName, 5);
        const same = (a?: string | null, b?: string) =>
          (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
        const matches = email
          ? found.filter((r) => same(r.email, email))
          : found.filter((r) => same(r.fullName, fullName));
        // Só usa o cadastro quando a correspondência é única (evita homônimos).
        if (matches.length === 1) {
          row.recordId = matches[0].id;
          row.registeredIdentityId = matches[0].identityId ?? null;
          row.document = matches[0].documentNumber ?? "";
          row.companyId = matches[0].companyId ?? undefined;
          row.companyName = matches[0].companyName ?? "";
        }
      } catch {
        /* cadastro indisponível: segue só com os dados do ClearID */
      }
      return row;
    }),
  );

  const start = parseUtc(visit.startDateTimeUtc) ?? new Date();
  const end = parseUtc(visit.endDateTimeUtc);
  return {
    visitEventId,
    eTag: visit.eTag ?? null,
    name: visit.visitEventName ?? "",
    reason: visit.reason ?? "",
    siteId: visit.siteId ?? "",
    locationIds: (visit.visitEventLocations ?? []).map((l) => l.locationId).filter(Boolean),
    checkedIn: visitVisitors.some((v) => Boolean(v.checkinTimestampUtc)),
    start: toLocalInput(start),
    end: end ? toLocalInput(end) : defaultEnd(start),
    requester: visit.requesterId ? picked(visit.requesterId) : null,
    hosts: (visit.hosts ?? [])
      .filter((h) => h.identityId)
      .map((h) => picked(h.identityId, h.displayName)),
    visitors: visitors.length ? visitors : [{ ...EMPTY_VISITOR }],
  };
}

/**
 * Edição de uma visita existente: carrega o estado atual do ClearID e abre o
 * formulário. `express` = edição pela Visita Express (mesmo layout simplificado).
 */
export function VisitEditForm({
  visitEventId,
  express = false,
}: {
  visitEventId: string;
  express?: boolean;
}) {
  const { t } = useT();
  // Sempre relê a visita ao abrir: a edição parte do estado atual do ClearID.
  const query = useQuery({
    queryKey: ["visit-edit", visitEventId],
    queryFn: () => loadVisitInitial(visitEventId),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  if (query.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <div className="space-y-4">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link to={express ? "/visita-express" : "/visitas"}>
            <ArrowLeft className="mr-1 h-4 w-4" /> {t("visits.back")}
          </Link>
        </Button>
        <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
          {(query.error as Error | null)?.message ?? "—"}
        </div>
      </div>
    );
  }
  return <VisitForm key={visitEventId} express={express} initial={query.data} />;
}

/**
 * Formulário de visita. `express` = Visita Express: só agenda, o nome da visita
 * é gerado a partir do primeiro visitante e o solicitante é o anfitrião.
 * `initial` = edição de uma visita existente (site e solicitante ficam fixos).
 */
export function VisitForm({
  express = false,
  initial,
  afterHeader,
}: {
  express?: boolean;
  initial?: VisitInitial;
  /** Conteúdo exibido logo abaixo do título, antes do formulário; recebe o site escolhido. */
  afterHeader?: (siteId: string) => ReactNode;
}) {
  const { t } = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const editing = Boolean(initial);
  const listPath = express ? "/visita-express" : "/visitas";
  const defaultSite = useDefaultSiteId();
  const cfg = useArgusConfig();
  const visitActiveProfile = useActiveProfile();
  // Opção de Configurações: vincular o visitante a uma identidade (habilita foto).
  // Na Visita Express a foto do visitante fica sempre disponível.
  const linkVisitor = Boolean(cfg.linkVisitorToIdentity) || express;
  // Exigências do visitante na Visita Express (Configurações do cliente).
  const clientSettings = useClientSettings(visitActiveProfile).data;
  const emailRequired = express && Boolean(clientSettings?.visitorEmailRequired);
  const photoRequired = express && Boolean(clientSettings?.visitorPhotoRequired);
  // Visita Express: o nome é gerado a partir do visitante. Na edição, só é
  // regenerado se o nome atual tiver sido gerado assim (não sobrescreve um nome livre).
  const autoName =
    express && (!initial || initial.name.trim() === expressVisitName(initial.visitors[0]));

  // "now" = Fluxo A (cria + check-in); "schedule" = Fluxo B (só agenda).
  const [mode, setMode] = useState<"now" | "schedule">(express || editing ? "schedule" : "now");
  const [name, setName] = useState(initial?.name ?? "");
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [siteId, setSiteId] = useState<string>(initial?.siteId ?? defaultSite ?? "");
  // Nova visita acompanha o site padrão, inclusive quando trocado na topbar.
  useEffect(() => {
    if (!editing && defaultSite) setSiteId(defaultSite);
  }, [editing, defaultSite]);
  // Ao trocar de cliente, o site escolhido era do cliente anterior e deixa de valer.
  const [siteProfile, setSiteProfile] = useState(visitActiveProfile);
  if (siteProfile !== visitActiveProfile) {
    setSiteProfile(visitActiveProfile);
    if (!editing) setSiteId(defaultSite ?? "");
  }
  // Padrão: início = agora, término = agora + 12h (ambos editáveis).
  const [start, setStart] = useState(() => initial?.start ?? toLocalInput(new Date()));
  const [end, setEnd] = useState(() => initial?.end ?? defaultEnd(new Date()));
  const [startEdited, setStartEdited] = useState(editing);
  const [endEdited, setEndEdited] = useState(editing);
  // Com a tela aberta entre uma visita e outra, as datas não alteradas acompanham o relógio.
  const followClock = !editing && !startEdited && !endEdited;
  useEffect(() => {
    if (!followClock) return;
    const timer = setInterval(() => {
      const now = new Date();
      setStart(toLocalInput(now));
      setEnd(defaultEnd(now));
    }, 30_000);
    return () => clearInterval(timer);
  }, [followClock]);
  const [requester, setRequester] = useState<Picked | null>(initial?.requester ?? null);
  const [hosts, setHosts] = useState<Picked[]>(initial?.hosts ?? []);
  const [visitors, setVisitors] = useState<VisitorRow[]>(
    initial?.visitors ?? [{ ...EMPTY_VISITOR }],
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Fluxo A concluído: visitantes com check-in, aguardando a credencial.
  const [checkedIn, setCheckedIn] = useState<VisitVisitor[] | null>(null);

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
      registeredIdentityId: r.identityId ?? null,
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
  const profileReasons = profile?.plannedVisitSettings?.visitReasons ?? [];
  // Na edição, o motivo original continua válido mesmo fora da lista do perfil.
  const reasons =
    initial?.reason && profileReasons.length > 0 && !profileReasons.includes(initial.reason)
      ? [initial.reason, ...profileReasons]
      : profileReasons;
  // Ao trocar de site/perfil, descarta o motivo que não existe na nova lista.
  const reasonsKey = reasons.join("|");
  useEffect(() => {
    if (reasons.length > 0 && reason && !reasons.includes(reason)) setReason("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reasonsKey]);

  // Área de visita (Visita Express): áreas do site habilitadas para visitas no ClearID.
  const [locationId, setLocationId] = useState<string>("");
  const locationsQuery = useQuery({
    queryKey: ["visit-locations", siteId],
    queryFn: () => argusApi.listVisitLocations(siteId),
    enabled: express && Boolean(siteId),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const locations = locationsQuery.data ?? [];
  const locationLabel = (id: string) => {
    const l = locations.find((x) => sameId(x.locationId, id));
    return l?.displayName || l?.name || id;
  };
  // Pré-seleção: a área padrão do usuário (Configurações), se for deste site;
  // senão, a área padrão de visitas do site no ClearID.
  useEffect(() => {
    const list = locationsQuery.data;
    if (editing || !list) return;
    setLocationId((current) => {
      if (current && list.some((l) => sameId(l.locationId, current))) return current;
      const pick =
        list.find((l) => sameId(l.locationId, cfg.defaultVisitorLocationId)) ??
        list.find((l) => l.isDefaultVisitLocation);
      return pick?.locationId ?? "";
    });
  }, [locationsQuery.data, editing, cfg.defaultVisitorLocationId]);

  const validate = () => {
    const e: Record<string, string> = {};
    if (!express && !name.trim()) e.name = t("visits.validation.required");
    if (!reason.trim()) e.reason = t("visits.validation.required");
    if (!siteId) e.siteId = t("visits.validation.required");
    if (!start) e.start = t("visits.validation.required");
    if (!end) e.end = t("visits.validation.required");
    if (start && end && new Date(end) <= new Date(start))
      e.end = t("visits.validation.endAfterStart");
    // Na edição o solicitante é fixo (o ClearID não permite trocá-lo).
    if (!express && !editing && !requester) e.requester = t("visits.validation.required");
    if (hosts.length === 0) {
      e.hosts = t(express ? "visits.validation.required" : "visits.validation.atLeastOneHost");
    }
    if (!visitors.some((v) => v.fullName.trim()))
      e.visitors = t("visits.validation.atLeastOneVisitor");
    visitors.forEach((v, i) => {
      const key = `visitor_${i}`;
      const hasName = Boolean(v.fullName.trim());
      const hasEmail = Boolean(v.email.trim());
      if (!express) {
        // Para ter foto, o visitante vira uma identidade (2b) — exige nome e e-mail.
        if (v.photo && (!hasName || !hasEmail)) e[key] = t("visits.validation.photoNeedsIdentity");
        return;
      }
      // Visita Express: nome e documento sempre; e-mail e foto conforme as
      // Configurações do cliente. Linha totalmente vazia é ignorada.
      const blank =
        !hasName && !hasEmail && !v.document.trim() && !v.companyName.trim() && !v.photo;
      if (blank) return;
      // Quem já está na visita não troca de foto por aqui.
      const needsPhoto = photoRequired && !v.visitorId;
      if (!hasName) e[key] = t("visits.validation.visitorNameRequired");
      else if (!v.document.trim()) e[key] = t("visits.validation.documentRequired");
      else if (emailRequired && !hasEmail) e[key] = t("visits.validation.emailRequired");
      else if ((needsPhoto || v.photo) && !hasEmail)
        e[key] = t("visits.validation.photoNeedsIdentity");
      else if (needsPhoto && !v.photo) e[key] = t("visits.validation.photoRequired");
    });
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  // 2b: como a API não tem foto de visitante, quando há foto criamos (ou
  // reaproveitamos por e-mail) uma identidade e subimos a foto nela; o visitante
  // fica vinculado a essa identidade (identityId). Devolve o id ou null.
  const resolveVisitorIdentity = async (v: VisitorRow): Promise<string | null> => {
    const companyName = v.companyName.trim();
    if (!v.photo && !companyName) return null;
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
        systemData: { activationDateUtc: toUtcIso(start), expirationDateUtc: toUtcIso(end) },
        ...(companyName ? { companyData: { companyName } } : {}),
      });
      id = created.identityId;
    }
    if (v.photo) await argusApi.uploadIdentityPicture(id, v.photo);
    // Sincroniza a identidade do visitante (best-effort; não bloqueia a visita).
    try {
      await argusApi.synchronizeIdentities([id], siteId);
    } catch {
      /* falha de sincronização não impede o visitante de entrar */
    }
    return id;
  };

  // O Security Center recebe a validade do titular pela identidade, não pela visita.
  const applyVisitPeriod = async (ids: string[], companyById: Map<string, string>) => {
    const period = { startUtc: toUtcIso(start), endUtc: toUtcIso(end) };
    const previous = initial
      ? { startUtc: toUtcIso(initial.start), endUtc: toUtcIso(initial.end) }
      : undefined;
    const results = await Promise.allSettled(
      ids.map((id) => argusApi.setVisitorAccessPeriod(id, period, previous, companyById.get(id))),
    );
    const errors = results.flatMap((r) =>
      r.status === "rejected" ? [(r.reason as Error).message] : [],
    );
    const changed = ids.filter((_, i) => {
      const r = results[i];
      return r.status === "fulfilled" && r.value;
    });
    if (changed.length) {
      try {
        await argusApi.synchronizeIdentities(changed, siteId);
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    if (errors.length) {
      toast.warning(t("visits.periodFailed", { message: errors.join("; ") }), { duration: 12000 });
    }
  };

  const create = useMutation({
    mutationFn: async () => {
      let recreated = false;
      const warnings: string[] = [];
      const rows = visitors.filter((v) => v.fullName.trim());
      // identityId resolvido por visitante (foto) — reaproveitado no cadastro.
      const identityIds: (string | null)[] = [];
      const builtVisitors = await Promise.all(
        rows.map(async (v, idx) => {
          // Visitante já existente mantém a identidade vinculada; quem vem do cadastro entra
          // com a identidade dele, que é onde está a foto.
          let identityId: string | null =
            v.identityId ?? (v.visitorId ? null : v.registeredIdentityId) ?? null;
          if (v.photo || (!identityId && v.companyName.trim())) {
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
            ...(v.visitorId ? { visitorId: v.visitorId } : {}),
            firstName,
            lastName: lastName || null,
            email: v.email.trim() || null,
            ...(identityId ? { identityId } : {}),
            ...(v.registrationCode ? { registrationCode: v.registrationCode } : {}),
          };
        }),
      );

      const createVisit = (visitors: typeof builtVisitors, locationIds: string[]) =>
        argusApi.createVisit({
          visitEventName: autoName ? expressVisitName(rows[0]) : name.trim(),
          startDateTimeUtc: toUtcIso(start),
          endDateTimeUtc: toUtcIso(end),
          reason: reason.trim(),
          siteId,
          // Visita Express: o solicitante é o próprio anfitrião.
          requesterId: (express ? hosts[0] : requester!).identityId,
          visitProfileId: profile?.visitProfileId ?? null,
          ...(express && locationIds.length
            ? { visitEventLocations: locationIds.map((id) => ({ locationId: id })) }
            : {}),
          // "Criar e receber agora" → type=Planned + check-in + credencial.
          // "Apenas agendar" → sem type: só cria (sem check-in, sem credencial).
          ...(mode === "now" ? { type: "Planned" } : {}),
          hosts: hosts.map((h) => ({ identityId: h.identityId })),
          visitors,
        });

      let visit: Awaited<ReturnType<typeof argusApi.createVisit>>;
      if (!initial) {
        visit = await createVisit(builtVisitors, locationId ? [locationId] : []);
      } else {
        try {
          visit = await argusApi.updateVisit(initial.visitEventId, {
            visitEventName: autoName ? expressVisitName(rows[0]) : name.trim(),
            startDateTimeUtc: toUtcIso(start),
            endDateTimeUtc: toUtcIso(end),
            reason: reason.trim(),
            hosts: hosts.map((h) => ({ identityId: h.identityId })),
            visitors: builtVisitors,
            eTag: initial.eTag,
          });
        } catch (e) {
          // O ClearID não altera visita com início próximo ou já passado. Na Visita Express,
          // sem check-in, a alteração vira uma visita nova e a anterior é excluída.
          if (!express || !isClearIdEditLocked((e as Error).message)) throw e;
          if (initial.checkedIn) throw new Error(t("visits.editLockedCheckedIn"));
          visit = await createVisit(
            builtVisitors.map(({ visitorId: _v, registrationCode: _r, ...rest }) => rest),
            initial.locationIds,
          );
          recreated = true;
          try {
            await argusApi.deleteVisit(initial.visitEventId);
          } catch (err) {
            toast.warning(t("visits.deleteOldFailed", { message: (err as Error).message }), {
              duration: 12000,
            });
          }
        }
      }

      const periodIds = rows.map((v, idx) => identityIds[idx] ?? v.registeredIdentityId);
      const companyById = new Map<string, string>();
      rows.forEach((v, idx) => {
        const id = periodIds[idx];
        if (id && v.companyName.trim()) companyById.set(id, v.companyName.trim());
      });
      await applyVisitPeriod(
        [...new Set(periodIds.filter((id): id is string => Boolean(id)))],
        companyById,
      );

      // Cadastro do sistema: grava/atualiza os visitantes para pesquisas futuras.
      // Falha aqui não desfaz a visita já gravada no ClearID — só avisa.
      try {
        const indexed = rows.map((v, idx) => ({ v, idx }));
        const toItem = ({ v, idx }: (typeof indexed)[number]) => ({
          id: v.recordId ?? null,
          fullName: v.fullName.trim(),
          email: v.email.trim() || null,
          documentNumber: v.document.trim() || null,
          companyId: v.companyId ?? null,
          companyName: v.companyName.trim() || null,
          identityId: identityIds[idx] ?? null,
        });
        const added = indexed.filter(({ v }) => !v.visitorId);
        // Quem já estava na visita não conta uma nova visita; sem cadastro,
        // e-mail ou documento não há como localizá-lo (gravar duplicaria).
        const kept = indexed.filter(
          ({ v }) => v.visitorId && (v.recordId || v.email.trim() || v.document.trim()),
        );
        if (added.length) await argusApi.upsertVisitors(added.map(toItem));
        if (kept.length) await argusApi.upsertVisitors(kept.map(toItem), false);
      } catch (e) {
        toast.warning(t("visits.registryFailed", { message: (e as Error).message }));
      }

      if (warnings.length) {
        toast.warning(t("visits.photoIssues"), {
          description: warnings.join("; "),
          duration: 12000,
        });
      }

      // Visita Express nova: check-in logo ao agendar. Falha no check-in não desfaz a visita.
      if (express && !initial) {
        try {
          const vs = await argusApi.listVisitVisitors(visit.visitEventId);
          const ids = vs.map((v) => v.visitorId).filter(Boolean);
          if (ids.length) await argusApi.checkInVisitors(visit.visitEventId, ids);
          return { visit, visitors: vs, recreated };
        } catch (e) {
          toast.warning(t("visits.expressCheckInFailed", { message: (e as Error).message }), {
            duration: 12000,
          });
        }
      }

      if (mode === "schedule") return { visit, visitors: [] as VisitVisitor[], recreated };

      // Fluxo A: busca os visitorId gerados e faz o check-in em lote.
      const vs = await argusApi.listVisitVisitors(visit.visitEventId);
      const ids = vs.map((v) => v.visitorId).filter(Boolean);
      if (ids.length) await argusApi.checkInVisitors(visit.visitEventId, ids);
      // Relê para trazer o identityId/estado já atualizados (necessário p/ credencial).
      const after = await argusApi.listVisitVisitors(visit.visitEventId);
      return { visit, visitors: after, recreated };
    },
    onSuccess: ({ visitors: vs, recreated }) => {
      if (initial) {
        toast.success(t(recreated ? "visits.recreated" : "visits.updated"));
        qc.invalidateQueries({ queryKey: ["visits"] });
        qc.invalidateQueries({ queryKey: ["visit-visitors", initial.visitEventId] });
        qc.removeQueries({ queryKey: ["visit-edit", initial.visitEventId] });
        navigate({ to: listPath });
        return;
      }
      if (express) {
        // Fica na tela, pronta para a próxima visita (mantém motivo, site e área).
        toast.success(
          vs.length ? t("visits.createdCheckedIn", { n: vs.length }) : t("visits.createdScheduled"),
        );
        qc.invalidateQueries({ queryKey: ["visits"] });
        setHosts([]);
        setVisitors([{ ...EMPTY_VISITOR }]);
        const now = new Date();
        setStart(toLocalInput(now));
        setEnd(defaultEnd(now));
        setStartEdited(false);
        setEndEdited(false);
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
      {express && !editing ? (
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t("visits.express.title")}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("visits.express.subtitle")}</p>
        </div>
      ) : (
        <div>
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to={listPath}>
              <ArrowLeft className="mr-1 h-4 w-4" /> {t("visits.back")}
            </Link>
          </Button>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground">
            {editing ? t("visits.editVisit") : t("visits.newVisit")}
          </h1>
          {editing && <p className="mt-1 text-sm text-muted-foreground">{t("visits.editHint")}</p>}
        </div>
      )}

      {afterHeader?.(siteId)}

      {/* Seletor de modo (Fluxo A x Fluxo B) — Visita Express e edição não têm check-in. */}
      {!express && !editing && (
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
            <Select value={siteId} onValueChange={setSiteId} disabled={editing}>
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
          {express ? (
            <Field label={t("visits.area")}>
              {editing ? (
                // O ClearID não aceita trocar a área de uma visita já criada.
                <>
                  <div className="flex min-h-9 flex-wrap items-center gap-1">
                    {initial!.locationIds.length === 0
                      ? "—"
                      : initial!.locationIds.map((id) => (
                          <Badge key={id} variant="secondary">
                            {locationLabel(id)}
                          </Badge>
                        ))}
                  </div>
                  <p className="text-xs text-muted-foreground">{t("visits.areaLockedHint")}</p>
                </>
              ) : locationsQuery.isError ? (
                <p className="text-xs text-destructive">
                  {(locationsQuery.error as Error).message}
                </p>
              ) : locationsQuery.isSuccess && locations.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("visits.areaEmpty")}</p>
              ) : (
                <Select value={locationId} onValueChange={setLocationId} disabled={!siteId}>
                  <SelectTrigger>
                    <SelectValue placeholder={t("visits.selectArea")} />
                  </SelectTrigger>
                  <SelectContent>
                    {locations.map((l) => (
                      <SelectItem key={l.locationId} value={l.locationId}>
                        {l.displayName || l.name || l.locationId}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          ) : (
            <div />
          )}
          <Field label={t("visits.start")} error={errors.start}>
            <DateTimeField
              value={start}
              onChange={(v) => {
                setStart(v);
                setStartEdited(true);
                // O término acompanha o início só enquanto é o padrão; informado, é mantido.
                if (v && !endEdited) setEnd(defaultEnd(new Date(v)));
              }}
            />
          </Field>
          <Field label={t("visits.end")} error={errors.end}>
            <DateTimeField
              value={end}
              onChange={(v) => {
                setEnd(v);
                setEndEdited(true);
              }}
            />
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
              {hosts.length > 0 ? (
                // Normalmente um só; visita criada fora da Express pode ter mais.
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
              ) : (
                <IdentityPicker allowAllSites onPick={(p) => setHosts([p])} />
              )}
            </Field>
          ) : (
            <>
              <Field label={t("visits.requester")} error={errors.requester}>
                {editing ? (
                  <Badge variant="secondary">{requester?.label ?? "—"}</Badge>
                ) : requester ? (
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
                  aria-required={express}
                  placeholder={express ? `${t("visits.fullName")} *` : t("visits.fullName")}
                  value={v.fullName}
                  onChange={(e) => updateVisitor(i, { fullName: e.target.value })}
                />
                <Input
                  type="email"
                  aria-label={t("common.email")}
                  aria-required={emailRequired || photoRequired}
                  placeholder={
                    emailRequired || photoRequired ? `${t("common.email")} *` : t("common.email")
                  }
                  value={v.email}
                  onChange={(e) => updateVisitor(i, { email: e.target.value })}
                />
                <Input
                  aria-label={t("visits.document")}
                  aria-required={express}
                  placeholder={express ? `${t("visits.document")} *` : t("visits.document")}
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
              {/* Visitante já existente na visita não troca de foto por aqui. */}
              {v.visitorId &&
                (v.identityId ? (
                  <div className="flex items-start gap-4">
                    <IdentityThumb identityId={v.identityId} className="h-32 w-32" />
                    <p className="text-sm font-medium">{t("visits.registeredPhoto")}</p>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">{t("visits.noRegisteredPhoto")}</p>
                ))}
              {linkVisitor && !v.visitorId && (
                <>
                  <PhotoCapture
                    value={v.photo}
                    onChange={(blob) => updateVisitor(i, { photo: blob })}
                  />
                  <p className="text-xs text-muted-foreground">
                    {photoRequired && (
                      <span className="font-medium text-foreground">
                        {t("visits.photoRequiredLabel")}{" "}
                      </span>
                    )}
                    {t("visits.photoHint")}
                  </p>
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
        {(!express || editing) && (
          <Button variant="outline" onClick={() => navigate({ to: listPath })}>
            {t("common.cancel")}
          </Button>
        )}
        <Button onClick={submit} disabled={create.isPending}>
          {create.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
          {editing
            ? t("visits.saveChanges")
            : mode === "now"
              ? t("visits.createAndCheckIn")
              : t("visits.schedule")}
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
          <Hourglass className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-pulse text-muted-foreground" />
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
          <SearchIcon busy={query.isFetching} />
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
            <Searching className="py-3" />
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
