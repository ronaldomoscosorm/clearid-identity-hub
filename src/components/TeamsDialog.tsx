import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ShieldCheck,
  ChevronRight,
  ChevronLeft,
  Loader2,
  Check,
  Lock,
  Plus,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { argusApi, type ClearIdTeamMember } from "@/lib/argus-client";
import { dateLocale, useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { DateTimeField } from "@/components/DateTimeField";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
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

type Row = { teamId: string; name: string; hint?: string; locked?: boolean };
type SiteRef = { siteId: string; name: string };
/** Inclusão/remoção já aceita pela API e ainda não refletida na consulta do ClearID. */
type Pending = { op: "add" | "remove"; at: number };
const PENDING_TTL_MS = 2 * 60 * 1000;
const ALL_SITES = "__all__";

function toUtcIso(local: string): string | null {
  if (!local) return null;
  const d = new Date(local);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function currentLocalDateTimeValue(): string {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
}

/** Datas do ClearID são UTC e podem vir sem o sufixo de fuso. */
function parseUtc(value?: string | null): Date | null {
  if (!value) return null;
  const d = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return isNaN(d.getTime()) ? null : d;
}

export function TeamsDialog({
  identityId,
  siteId,
  sites,
}: {
  identityId: string;
  /** Site de lotação da pessoa (escopo padrão das chamadas). */
  siteId?: string | null;
  /**
   * Sites cujas regras entram no catálogo (os sites do cliente que o usuário
   * logado pode acessar). Sem a lista, usa só `siteId`.
   */
  sites?: SiteRef[];
}) {
  const { t } = useT();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);

  // Sites consultados: a lista informada, garantindo o site da pessoa; ou só ele.
  const querySites = useMemo<SiteRef[]>(() => {
    const list = (sites ?? []).filter((x) => !!x.siteId);
    if (siteId && !list.some((x) => x.siteId === siteId)) {
      list.push({ siteId, name: list.length ? siteId.slice(0, 8) : "" });
    }
    return list;
  }, [sites, siteId]);
  const sitesKey = querySites.map((x) => x.siteId).join(",");
  // Filtro por site das regras disponíveis: abre no site da pessoa.
  const [siteFilter, setSiteFilter] = useState(ALL_SITES);
  const multiSite = querySites.length > 1;
  useEffect(() => {
    setSiteFilter(multiSite && siteId ? siteId : ALL_SITES);
  }, [multiSite, siteId]);

  // Catálogo = união das regras de cada site (uma chamada por site), com o(s)
  // site(s) de cada regra para exibição e para escopar incluir/remover.
  const allQuery = useQuery({
    queryKey: ["teams-all", sitesKey || "default"],
    queryFn: async () => {
      const teams = new Map<string, { teamId: string; name: string }>();
      const teamSites = new Map<string, SiteRef[]>();
      if (querySites.length === 0) {
        for (const tm of await argusApi.listTeams({ take: 1000, siteId })) {
          teams.set(tm.teamId, { teamId: tm.teamId, name: tm.name });
        }
        return { teams: [...teams.values()], teamSites };
      }
      const results = await Promise.all(
        querySites.map(async (st) => ({
          site: st,
          teams: await argusApi.listTeams({ take: 1000, siteId: st.siteId }).catch(() => []),
        })),
      );
      for (const r of results) {
        for (const tm of r.teams) {
          if (!teams.has(tm.teamId)) teams.set(tm.teamId, { teamId: tm.teamId, name: tm.name });
          const arr = teamSites.get(tm.teamId) ?? [];
          if (!arr.some((x) => x.siteId === r.site.siteId)) arr.push(r.site);
          teamSites.set(tm.teamId, arr);
        }
      }
      return { teams: [...teams.values()], teamSites };
    },
    enabled: open,
    staleTime: 5 * 60 * 1000,
  });
  const teamSites = allQuery.data?.teamSites;
  // Site usado nas chamadas de incluir/remover: o do catálogo da regra, senão o da pessoa.
  const siteForTeam = (teamId: string): string | null | undefined =>
    teamSites?.get(teamId)?.[0]?.siteId ?? siteId;
  const hintForTeam = (teamId: string): string | undefined => {
    if (querySites.length < 2) return undefined;
    const names = (teamSites?.get(teamId) ?? []).map((x) => x.name).filter(Boolean);
    return names.length ? names.join(", ") : undefined;
  };
  const assignedKey = ["identity-teams", identityId, siteId ?? "default"] as const;
  const assignedQuery = useQuery({
    queryKey: assignedKey,
    queryFn: () => argusApi.getIdentityTeams(identityId, { siteId }),
    enabled: open,
  });

  // O índice do ClearID demora a refletir inclusões/remoções, e ao reabrir o
  // diálogo a consulta vem primeiro do cache. As alterações aceitas pela API
  // ficam aplicadas sobre o resultado da consulta até o servidor confirmá-las
  // (ou expirarem), em vez de a lista voltar ao estado anterior.
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const serverIds = useMemo(
    () => new Set((assignedQuery.data ?? []).map((m) => m.teamId)),
    [assignedQuery.data],
  );
  useEffect(() => {
    setPending((prev) => {
      const now = Date.now();
      const keep = Object.entries(prev).filter(
        ([id, p]) => now - p.at < PENDING_TTL_MS && (p.op === "add") !== serverIds.has(id),
      );
      return keep.length === Object.keys(prev).length ? prev : Object.fromEntries(keep);
    });
  }, [serverIds, assignedQuery.dataUpdatedAt]);
  const assignedIds = useMemo(() => {
    const next = new Set(serverIds);
    for (const [id, p] of Object.entries(pending)) {
      if (p.op === "add") next.add(id);
      else next.delete(id);
    }
    return next;
  }, [serverIds, pending]);

  const loading = allQuery.isLoading || assignedQuery.isLoading;

  const memberById = useMemo(() => {
    const m = new Map<string, ClearIdTeamMember>();
    (assignedQuery.data ?? []).forEach((x) => m.set(x.teamId, x));
    return m;
  }, [assignedQuery.data]);

  const nameById = useMemo(() => {
    const m = new Map<string, string>();
    (allQuery.data?.teams ?? []).forEach((tm) => m.set(tm.teamId, tm.name));
    (assignedQuery.data ?? []).forEach((x) => {
      if (!m.has(x.teamId)) m.set(x.teamId, x.teamName ?? x.teamId);
    });
    return m;
  }, [allQuery.data, assignedQuery.data]);

  const catalogIds = useMemo(
    () => (allQuery.data?.teams ?? []).map((tm) => tm.teamId),
    [allQuery.data],
  );

  const formatDate = (d: Date) =>
    d.toLocaleString(dateLocale(), { dateStyle: "short", timeStyle: "short" });
  // Vínculo travado = atribuído por política de provisionamento do ClearID.
  const isLocked = (teamId: string) => memberById.get(teamId)?.locked === true;
  const assignedHint = (teamId: string): string | undefined => {
    const m = memberById.get(teamId);
    const start = parseUtc(m?.startDateTimeUtc);
    const end = parseUtc(m?.removalDateTimeUtc);
    const parts = [
      isLocked(teamId) ? t("teams.automatic") : null,
      start && start.getTime() > Date.now()
        ? t("teams.fromDate", { date: formatDate(start) })
        : null,
      end ? t("rules.untilDate", { date: formatDate(end) }) : null,
      hintForTeam(teamId),
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : undefined;
  };

  const byName = (a: Row, b: Row) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const inSiteFilter = (teamId: string) =>
    siteFilter === ALL_SITES || (teamSites?.get(teamId) ?? []).some((x) => x.siteId === siteFilter);
  const available: Row[] = catalogIds
    .filter((id) => !assignedIds.has(id) && inSiteFilter(id))
    .map((id) => ({ teamId: id, name: nameById.get(id) ?? id, hint: hintForTeam(id) }))
    .sort(byName);
  const assigned: Row[] = [...assignedIds]
    .map((id) => ({
      teamId: id,
      name: nameById.get(id) ?? id,
      hint: assignedHint(id),
      locked: isLocked(id),
    }))
    .sort(byName);

  const [leftSel, setLeftSel] = useState<Set<string>>(new Set());
  const [rightSel, setRightSel] = useState<Set<string>>(new Set());
  const [confirmRemove, setConfirmRemove] = useState<string[] | null>(null);
  // Regras aguardando o período para serem incluídas.
  const [periodFor, setPeriodFor] = useState<string[] | null>(null);
  const [startAt, setStartAt] = useState("");
  const [endAt, setEndAt] = useState("");

  // Marca as alterações aceitas e reconsulta o ClearID até ele refleti-las.
  const applied = (ids: string[], op: Pending["op"]) => {
    const at = Date.now();
    setPending((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, { op, at }])) }));
    qc.invalidateQueries({ queryKey: ["team-members"] });
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        if (attempt > 0) await wait(1500 * attempt);
        const fresh = await argusApi.getIdentityTeams(identityId, { siteId });
        qc.setQueryData(assignedKey, fresh);
        const have = new Set(fresh.map((m) => m.teamId));
        if (ids.every((id) => (op === "add") === have.has(id))) break;
      }
    })().catch(() => undefined);
  };

  // Uma chamada por regra: as que deram certo valem mesmo se outra falhar.
  const runEach = async (ids: string[], call: (teamId: string) => Promise<unknown>) => {
    const results = await Promise.allSettled(ids.map(call));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    return {
      ok: ids.filter((_, i) => results[i].status === "fulfilled"),
      error: failed ? ((failed.reason as Error)?.message ?? String(failed.reason)) : null,
    };
  };

  const include = useMutation({
    mutationFn: (vars: { ids: string[]; start: string | null; end: string | null }) =>
      runEach(vars.ids, (tid) => {
        const teamSiteId = siteForTeam(tid);
        return argusApi.addTeamMembers(tid, {
          identityIds: [identityId],
          sourceId: teamSiteId ?? null,
          startDateTimeUtc: vars.start,
          endDateTimeUtc: vars.end,
          reason: "Portal Argus",
          siteId: teamSiteId,
        });
      }),
    onSuccess: ({ ok, error }) => {
      if (ok.length) {
        toast.success(t("teams.included", { n: ok.length }));
        applied(ok, "add");
      }
      if (error) toast.error(error);
      setLeftSel(new Set());
      setPeriodFor(null);
    },
  });

  const remove = useMutation({
    mutationFn: (ids: string[]) =>
      runEach(ids, async (tid) => {
        const res = await argusApi.removeTeamMembers(tid, {
          identityIds: [identityId],
          siteId: siteForTeam(tid),
        });
        // A API responde 200 com removed=0 quando não acha o vínculo no ClearID.
        const removed = (res as { data?: { removed?: number } } | null)?.data?.removed;
        if (removed === 0)
          throw new Error(t("teams.notRemoved", { name: nameById.get(tid) ?? tid }));
      }),
    onSuccess: ({ ok, error }) => {
      if (ok.length) {
        toast.success(t("teams.removed", { n: ok.length }));
        applied(ok, "remove");
      }
      if (error) toast.error(error);
      setRightSel(new Set());
    },
  });

  const openPeriod = () => {
    setStartAt(currentLocalDateTimeValue());
    setEndAt("");
    setPeriodFor([...leftSel]);
  };

  const confirmInclude = () => {
    if (!startAt) return toast.error(t("rules.startDateRequired"));
    const start = new Date(startAt);
    if (isNaN(start.getTime())) return toast.error(t("rules.startDateInvalid"));
    if (endAt) {
      const end = new Date(endAt);
      if (isNaN(end.getTime())) return toast.error(t("rules.endDateInvalid"));
      if (end <= start) return toast.error(t("rules.endAfterStart"));
    }
    include.mutate({ ids: periodFor ?? [], start: toUtcIso(startAt), end: toUtcIso(endAt) });
  };

  const busy = include.isPending || remove.isPending;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) {
          setLeftSel(new Set());
          setRightSel(new Set());
        }
      }}
    >
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <ShieldCheck className="mr-1 h-4 w-4" /> {t("teams.button")}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-[760px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" /> {t("teams.title")}
          </DialogTitle>
          <DialogDescription>{t("teams.description")}</DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" /> {t("common.loading")}
          </div>
        ) : (
          <div className="grid items-stretch gap-3 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            <ListColumn
              title={t("teams.available")}
              rows={available}
              selected={leftSel}
              onToggle={(idx) => toggle(setLeftSel, idx)}
              searchPlaceholder={t("teams.search")}
              emptyLabel={t("teams.empty")}
              disabled={busy}
              filter={
                multiSite && (
                  <Select
                    value={siteFilter}
                    onValueChange={(v) => {
                      setSiteFilter(v);
                      // Seleção de regras que saem da lista não pode ser incluída às cegas.
                      setLeftSel(new Set());
                    }}
                  >
                    <SelectTrigger className="h-8" aria-label={t("visits.site")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL_SITES}>{t("identities.filter.allSites")}</SelectItem>
                      {querySites.map((st) => (
                        <SelectItem key={st.siteId} value={st.siteId}>
                          {st.name || st.siteId}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )
              }
            />

            <div className="flex justify-center gap-2 sm:flex-col sm:justify-center">
              <Button
                type="button"
                size="sm"
                disabled={leftSel.size === 0 || busy}
                onClick={openPeriod}
                title={t("teams.include")}
              >
                {include.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    <span className="hidden sm:inline">{t("teams.include")}</span>
                    <ChevronRight className="h-4 w-4" />
                  </>
                )}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={rightSel.size === 0 || busy}
                onClick={() => setConfirmRemove([...rightSel])}
                title={t("teams.remove")}
              >
                {remove.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    <ChevronLeft className="h-4 w-4" />
                    <span className="hidden sm:inline">{t("teams.remove")}</span>
                  </>
                )}
              </Button>
            </div>

            <ListColumn
              title={t("teams.assigned")}
              rows={assigned}
              selected={rightSel}
              onToggle={(idx) => toggle(setRightSel, idx)}
              searchPlaceholder={t("teams.search")}
              emptyLabel={t("teams.empty")}
              disabled={busy}
              lockedTitle={t("teams.automaticHint")}
            />
          </div>
        )}
      </DialogContent>

      <Dialog
        open={periodFor !== null}
        onOpenChange={(v) => !v && !include.isPending && setPeriodFor(null)}
      >
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{t("teams.periodTitle")}</DialogTitle>
            <DialogDescription>
              {t("teams.periodDesc", { n: periodFor?.length ?? 0 })}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1">
              <Label htmlFor="teamStartAt">{t("rules.startDate")}</Label>
              <DateTimeField id="teamStartAt" value={startAt} onChange={setStartAt} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="teamEndAt">{t("rules.endDate")}</Label>
              <div className="flex gap-2">
                {endAt ? (
                  <>
                    <DateTimeField
                      id="teamEndAt"
                      value={endAt}
                      onChange={setEndAt}
                      className="min-w-0 flex-1"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => setEndAt("")}
                      disabled={include.isPending}
                      aria-label={t("rules.clearEndDate")}
                      title={t("rules.clear")}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </>
                ) : (
                  <>
                    <Input
                      id="teamEndAt"
                      type="text"
                      value=""
                      readOnly
                      aria-label={t("rules.endDateBlank")}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setEndAt(currentLocalDateTimeValue())}
                      disabled={include.isPending}
                    >
                      <Plus className="mr-2 h-4 w-4" /> {t("rules.set")}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </div>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPeriodFor(null)}
              disabled={include.isPending}
            >
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={confirmInclude} disabled={include.isPending}>
              {include.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {t("teams.include")} ({periodFor?.length ?? 0})
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmRemove !== null} onOpenChange={(v) => !v && setConfirmRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("teams.confirmRemoveTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("teams.confirmRemoveDesc", { n: confirmRemove?.length ?? 0 })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={remove.isPending}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={remove.isPending}
              onClick={(e) => {
                e.preventDefault();
                const ids = confirmRemove ?? [];
                setConfirmRemove(null);
                if (ids.length) remove.mutate(ids);
              }}
            >
              {t("teams.remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}

function toggle(setter: React.Dispatch<React.SetStateAction<Set<string>>>, teamId: string) {
  setter((prev) => {
    const next = new Set(prev);
    if (next.has(teamId)) next.delete(teamId);
    else next.add(teamId);
    return next;
  });
}

function ListColumn({
  title,
  rows,
  selected,
  onToggle,
  searchPlaceholder,
  emptyLabel,
  disabled,
  lockedTitle,
  filter,
}: {
  title: string;
  rows: Row[];
  selected: Set<string>;
  onToggle: (teamId: string) => void;
  searchPlaceholder: string;
  emptyLabel: string;
  disabled: boolean;
  /** Explicação exibida nas linhas travadas (não selecionáveis). */
  lockedTitle?: string;
  /** Filtro extra exibido acima da busca (ex.: site). */
  filter?: React.ReactNode;
}) {
  const [q, setQ] = useState("");
  const filtered = q.trim()
    ? rows.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase()))
    : rows;

  return (
    <div className="flex min-h-0 flex-col rounded-md border">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <span className="text-sm font-medium">{title}</span>
        <Badge variant="secondary">{rows.length}</Badge>
      </div>
      <div className="space-y-2 border-b p-2">
        {filter}
        <Input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={searchPlaceholder}
          className="h-8"
        />
      </div>
      <div className="max-h-64 min-h-[8rem] flex-1 overflow-y-auto p-1">
        {filtered.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{emptyLabel}</p>
        ) : (
          filtered.map((r) => {
            const isSel = selected.has(r.teamId);
            return (
              <button
                key={r.teamId}
                type="button"
                disabled={disabled || r.locked}
                title={r.locked ? lockedTitle : undefined}
                onClick={() => onToggle(r.teamId)}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50 ${
                  isSel ? "bg-primary/10 ring-1 ring-primary/40" : ""
                }`}
              >
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                    isSel
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-muted-foreground/40"
                  }`}
                >
                  {isSel && <Check className="h-3 w-3" />}
                  {r.locked && <Lock className="h-3 w-3 text-muted-foreground" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{r.name}</span>
                  {r.hint && (
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {r.hint}
                    </span>
                  )}
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
