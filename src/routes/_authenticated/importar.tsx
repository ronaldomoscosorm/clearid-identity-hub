import { audit, auditDelete } from "@/lib/audit";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Upload, FileSpreadsheet, Loader2, CheckCircle2, AlertTriangle, Save, Trash2, Download } from "lucide-react";
import { toast } from "sonner";
import {
  argusApi,
  ArgusApiError,
  useDefaultSiteId,
  useActiveProfile,
  type IdentityImportResult,
  type ImportTeamSummary,
} from "@/lib/argus-client";
import { useUserScope } from "@/lib/user-scope";
import {
  withSiteId,
  applyColumnMapping,
  readHeaders,
  normalizeHeader,
  EMPLOYER_CODE_TARGET,
  EMPLOYER_NAME_TARGET,
  CLEARID_SITE_NAME_TARGET,
  CLIENT_NAME_TARGET,
  TEAM_NAME_TARGET,
  WORKER_TYPE_TARGET,
  normKey,
  listSheets,
  readDistinctValues,
  type PreparedGroup,
  NATIVE_TARGET_PREFIX,
  CF_TARGET_PREFIX,
  type EmployerSiteMap,
} from "@/lib/import-file";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { pickLang } from "@/lib/custom-fields";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { DROP_ACTIVE_CLASS, setInputFiles, useFileDrop } from "@/lib/file-drop";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const Route = createFileRoute("/_authenticated/importar")({
  head: () => ({ meta: [{ title: "Importar — Argus ClearID" }] }),
  component: ImportPage,
});

const ACCEPT = ".csv,.xlsx,.xls";

// Valor de UI para "ignorar coluna" (o Radix Select não aceita value vazio).
const IGNORE = "__ignore__";
// Sentinela de UI para "sem tipo de trabalhador padrão".
const NO_WT = "__none__";
const NO_TEAM = "__none__";

// Campos NATIVOS do import (coluna aceita pelo backend → rótulo amigável).
const NATIVE_TARGETS: { key: string; label: string }[] = [
  { key: "firstName", label: "Nome" },
  { key: "lastName", label: "Sobrenome" },
  { key: "middleName", label: "Nome do meio" },
  { key: "displayName", label: "Nome social" },
  { key: "email", label: "E-mail" },
  { key: "employeeNumber", label: "Matrícula" },
  { key: "externalId", label: "ID externo" },
  { key: "companyName", label: "Empresa" },
  { key: "jobTitle", label: "Cargo" },
  { key: "departmentName", label: "Departamento" },
  { key: "supervisorName", label: "Supervisor" },
  { key: "siteId", label: "Site (ID ClearID)" },
  { key: "birthday", label: "Nascimento" },
  { key: "phoneNumberPrimary", label: "Telefone" },
  { key: "phoneNumberSecondary", label: "Telefone secundário" },
  { key: "secondaryEmail", label: "E-mail secundário" },
  { key: "countryCode", label: "País (código)" },
  { key: "activationDate", label: "Data de ativação" },
  { key: "expirationDate", label: "Data de expiração" },
  { key: "description", label: "Descrição" },
  { key: "status", label: "Status" },
];

// Aliases de cabeçalho → alvo nativo (normalizados). Cobrem o template oficial
// "ClearID Identity Request CSV" da Genetec e variações comuns.
const NATIVE_ALIASES: Record<string, string> = {
  company: "companyName",
  empresa: "companyName",
  employeeid: "employeeNumber",
  matricula: "employeeNumber",
  department: "departmentName",
  departamento: "departmentName",
  mobilephonenumber: "phoneNumberPrimary",
  phone: "phoneNumberPrimary",
  telefone: "phoneNumberPrimary",
  celular: "phoneNumberPrimary",
  preferredname: "displayName",
  nomesocial: "displayName",
  country: "countryCode",
  pais: "countryCode",
  cargo: "jobTitle",
  supervisor: "supervisorName",
  sobrenome: "lastName",
  nascimento: "birthday",
};

type ImportRow = IdentityImportResult["rows"][number];

// Marcadores de mensagem que indicam erro/aviso relevante para o relatório.
const ISSUE_RE = /falha|erro|ignorad|não é campo|sem chave|sem 'campos|sem site/i;

/** A linha teve algum problema (falha, pulada, ou mensagem de erro/aviso)? */
/** Classificação de uma linha do resultado, para o filtro e a seleção. */
type RowKind = "new" | "changed" | "unchanged" | "skipped" | "issue";
function rowKind(r: ImportRow): RowKind {
  const a = r.action;
  if (a === "WouldCreate" || a === "Created") return "new";
  if (a === "WouldUpdate" || a === "Updated") return r.unchanged ? "unchanged" : "changed";
  if (r.skipReason === "unchanged") return "unchanged";
  if (r.skipReason) return "skipped";
  return "issue";
}

function rowHasIssue(r: ImportRow): boolean {
  if (r.alreadyImported || r.skipReason) return false;
  const a = r.action.toLowerCase();
  if (a.includes("fail") || a.includes("skip")) return true;
  return r.messages.some((m) => ISSUE_RE.test(m));
}

/** Monta um CSV detalhado só com as linhas problemáticas. */
function buildErrorReport(result: IdentityImportResult): string {
  const esc = (v: string) => `"${(v ?? "").replace(/"/g, '""')}"`;
  const header = ["Linha", "Ação", "Identidade", "ExternalId", "Email", "Mensagens"];
  const lines = [header.map(esc).join(",")];
  for (const r of result.rows) {
    if (!rowHasIssue(r)) continue;
    lines.push(
      [
        String(r.rowNumber),
        r.action,
        r.displayName ?? "",
        r.externalId ?? "",
        r.email ?? "",
        r.messages.join(" | "),
      ]
        .map((c) => esc(String(c)))
        .join(","),
    );
  }
  return lines.join("\r\n");
}

function actionTone(action: string): { variant: "default" | "secondary" | "outline" | "destructive"; label: string } {
  const a = action.toLowerCase();
  if (a.includes("fail")) return { variant: "destructive", label: action };
  if (a.includes("skip")) return { variant: "outline", label: action };
  return { variant: a.includes("would") ? "secondary" : "default", label: action };
}

function ImportPage() {
  const { t } = useT();
  const defaultSiteId = useDefaultSiteId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [siteId, setSiteId] = useState<string>(defaultSiteId ?? "");
  // Origem do site: "single" = um site para todo o lote; "employer" = resolver
  // por linha pelo código/nome do site da Employer (via employer_sites).
  const [siteMode, setSiteMode] = useState<"single" | "employer" | "mapped">("single");
  const [dryRun, setDryRun] = useState(true);
  const [afastamentoOnly, setAfastamentoOnly] = useState(false);
  // Lote: quantidade de registros (vazio = todos) e pular quem já foi importado.
  const [batchSize, setBatchSize] = useState<string>("");
  // O que executar: todos, apenas novos (pula quem já existe) ou apenas alterados.
  const [importMode, setImportMode] = useState<"all" | "new" | "changed">("new");
  // Arquivo preparado na última simulação: reaproveitado em "importar selecionados"
  // (mesma numeração de linhas) + linhas marcadas pelo usuário.
  // Um arquivo preparado por cliente (sem coluna de cliente: um único grupo, do cliente ativo).
  const [lastPrepared, setLastPrepared] = useState<PreparedGroup[] | null>(null);
  // Aba da planilha a importar (arquivos com várias abas: capa/resumo + dados).
  const [sheets, setSheets] = useState<string[]>([]);
  const [sheet, setSheet] = useState<string>("");
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set());
  const [result, setResult] = useState<IdentityImportResult | null>(null);
  // Tela de mapeamento (modo "mapped"): cabeçalhos da planilha + coluna→alvo.
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [defaultWorkerTypeId, setDefaultWorkerTypeId] = useState<string>("");
  const [mappingName, setMappingName] = useState<string>("");
  // Regra (team) em que as pessoas importadas são incluídas ao final ("" = nenhuma).
  // Alternativa: coluna da planilha mapeada para "Regra · Nome" (uma regra por linha).
  const [teamId, setTeamId] = useState<string>("");
  // Arquivo preparado na simulação só vale para os mesmos parâmetros.
  useEffect(() => setLastPrepared(null), [mapping, defaultWorkerTypeId, importMode, siteMode, sheet, teamId]);
  const [selectedMappingId, setSelectedMappingId] = useState<string>("");

  const importActiveProfile = useActiveProfile();
  // Mapeamento Employer → siteId (para o modo "employer").
  const employerSitesQuery = useQuery({
    queryKey: ["employer-sites", importActiveProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("employer_sites")
        .select("id, site_id, nome, codigo")
        .eq("profile", importActiveProfile);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(importActiveProfile),
  });
  // Regras de acesso vinculadas aos sites da Employer (modo "employer"): siteId → regras.
  const employerSiteTeamsQuery = useQuery({
    queryKey: ["employer-site-teams", importActiveProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("employer_site_teams")
        .select("employer_site_id, team_id, team_name")
        .eq("profile", importActiveProfile);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(importActiveProfile),
  });
  const employerSiteTeams = useMemo(() => {
    const siteByLink = new Map((employerSitesQuery.data ?? []).map((r) => [r.id, r.site_id] as const));
    const out = new Map<string, { teamId: string; name: string }[]>();
    for (const r of employerSiteTeamsQuery.data ?? []) {
      const siteId = siteByLink.get(r.employer_site_id);
      if (!siteId) continue;
      const list = out.get(siteId) ?? [];
      if (!list.some((x) => x.teamId === r.team_id)) list.push({ teamId: r.team_id, name: r.team_name ?? r.team_id });
      out.set(siteId, list);
    }
    return out;
  }, [employerSitesQuery.data, employerSiteTeamsQuery.data]);
  const employerMap: EmployerSiteMap = useMemo(() => {
    const byCodigo = new Map<string, string>();
    const byNome = new Map<string, string>();
    for (const r of employerSitesQuery.data ?? []) {
      if (r.codigo) byCodigo.set(r.codigo.toLowerCase(), r.site_id);
      if (r.nome) byNome.set(r.nome.toLowerCase(), r.site_id);
    }
    return { byCodigo, byNome };
  }, [employerSitesQuery.data]);
  // Campos CUSTOMIZÁVEIS do cliente — alvos disponíveis no mapeamento.
  const cfDefsQuery = useQuery({
    queryKey: ["import-cf-defs", importActiveProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("custom_field_definitions")
        .select("custom_field_name, display_name")
        .eq("profile", importActiveProfile);
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(importActiveProfile),
  });
  const cfTargets = useMemo(
    () =>
      (cfDefsQuery.data ?? [])
        .map((d) => ({
          name: d.custom_field_name,
          label: pickLang(d.display_name) || d.custom_field_name,
        }))
        .sort((a, b) => a.label.localeCompare(b.label, "pt-BR")),
    [cfDefsQuery.data],
  );

  // Tipos de trabalhador do cliente — para o "tipo padrão" do mapeamento.
  const workerTypesQuery = useQuery({
    queryKey: ["import-worker-types", importActiveProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("worker_types")
        .select("id, name, code, name_i18n, argus_worker_type_code")
        .eq("profile", importActiveProfile)
        .eq("is_active", true)
        .order("display_index", { ascending: true, nullsFirst: false });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(importActiveProfile),
  });
  const workerTypes = workerTypesQuery.data ?? [];

  // Mapeamentos salvos deste cliente (import_mappings).
  const mappingsQuery = useQuery({
    queryKey: ["import-mappings", importActiveProfile],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("import_mappings")
        .select("id, name, mapping, default_worker_type_id")
        .eq("profile", importActiveProfile)
        .order("name");
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: Boolean(importActiveProfile),
  });

  // Carrega um mapeamento salvo (descrição, colunas e tipo padrão).
  const loadMapping = (id: string) => {
    setSelectedMappingId(id);
    const m = (mappingsQuery.data ?? []).find((x) => x.id === id);
    if (!m) return;
    setMappingName(m.name);
    setDefaultWorkerTypeId(m.default_worker_type_id ?? "");
    setMapping({ ...((m.mapping as Record<string, string>) ?? {}) });
  };

  // Salva (cria ou sobrescreve pela descrição) o mapeamento atual.
  const saveMapping = useMutation({
    mutationFn: async () => {
      const name = mappingName.trim();
      if (!name) throw new Error(t("import.map.nameRequired"));
      const payload = {
        profile: importActiveProfile,
        name,
        mapping: mapping as unknown as Json,
        default_worker_type_id: defaultWorkerTypeId || null,
      };
      const existing = (mappingsQuery.data ?? []).find(
        (x) => x.name.toLowerCase() === name.toLowerCase(),
      );
      if (existing) {
        const { error } = await supabase
          .from("import_mappings")
          .update(payload)
          .eq("id", existing.id);
        if (error) throw new Error(error.message);
      } else {
        const { error } = await supabase.from("import_mappings").insert(payload);
        if (error) throw new Error(error.message);
      }
    },
    onSuccess: () => {
      audit({ action: "updated", entityType: "import_mapping", entityLabel: mappingName.trim(), summary: `Salvou o mapeamento de importação ${mappingName.trim()}`, details: { mapping } });
      toast.success(t("import.map.savedOk"));
      mappingsQuery.refetch();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  // Exclui o mapeamento salvo selecionado.
  const deleteMapping = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("import_mappings").delete().eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: (_d, id) => {
      auditDelete("import_mapping", String(id), null, "o mapeamento de importação");
      toast.success(t("import.map.removed"));
      setSelectedMappingId("");
      mappingsQuery.refetch();
    },
    onError: (e) => toast.error((e as Error).message),
  });

  // Sugere o alvo de uma coluna casando o cabeçalho (normalizado) com os campos.
  const suggestTarget = useMemo(() => {
    const cfByNorm = new Map<string, string>();
    for (const c of cfTargets) {
      cfByNorm.set(normalizeHeader(c.name), CF_TARGET_PREFIX + c.name);
      cfByNorm.set(normalizeHeader(c.label), CF_TARGET_PREFIX + c.name);
    }
    const natByNorm = new Map<string, string>();
    for (const n of NATIVE_TARGETS) {
      natByNorm.set(normalizeHeader(n.key), NATIVE_TARGET_PREFIX + n.key);
      natByNorm.set(normalizeHeader(n.label), NATIVE_TARGET_PREFIX + n.key);
    }
    return (header: string): string => {
      const h = normalizeHeader(header);
      if (["cliente", "client", "nome do cliente", "perfil"].includes(h)) return CLIENT_NAME_TARGET;
      // Regra de acesso (team) por linha: incluída após a importação.
      if (["regra", "regra de acesso", "regras", "team", "grupo", "grupo de acesso", "access rule", "role"].includes(h)) {
        return TEAM_NAME_TARGET;
      }
      if (["filial", "nome (employer)"].includes(h)) return EMPLOYER_NAME_TARGET;
      if (["codigo", "cod", "codigo (employer)"].includes(h)) return EMPLOYER_CODE_TARGET;
      // "Site" com o NOME do site (template Genetec) → resolve pelo catálogo ClearID.
      if (["site", "site name", "sitename", "nome do site", "nomesite"].includes(h)) {
        return CLEARID_SITE_NAME_TARGET;
      }
      // Tipo de trabalhador por linha (nome/código do tipo cadastrado no cliente).
      if (["tipo", "tipo de trabalhador", "tipo trabalhador", "worker type", "workertype", "categoria"].includes(h)) {
        return WORKER_TYPE_TARGET;
      }
      // Aliases do template Genetec / variações comuns (company, employeeId, department…).
      const alias = NATIVE_ALIASES[h.replace(/\s+/g, "")];
      if (alias) return NATIVE_TARGET_PREFIX + alias;
      return cfByNorm.get(h) ?? natByNorm.get(h) ?? "";
    };
  }, [cfTargets]);

  // Sugestão do modo Employer (planilhas de RH): Filial/Código → site da Employer,
  // Nome → firstName, CPF → campo de CPF do cliente (ou externalId), datas de
  // admissão/afastamento → campos do cliente. Cai na sugestão genérica.
  const suggestEmployerTarget = useMemo(() => {
    const cfLike = (re: RegExp) => {
      const c = cfTargets.find((x) => re.test(x.name));
      return c ? CF_TARGET_PREFIX + c.name : "";
    };
    return (header: string): string => {
      const h = normalizeHeader(header);
      if (["filial", "nome filial", "unidade", "nome (employer)"].includes(h)) return EMPLOYER_NAME_TARGET;
      if (["codigo", "cod", "codigo filial", "codigo (employer)"].includes(h)) return EMPLOYER_CODE_TARGET;
      if (["nome", "nome completo", "funcionario", "colaborador"].includes(h)) {
        return NATIVE_TARGET_PREFIX + "firstName";
      }
      if (h === "cpf") return cfLike(/cpf/i) || NATIVE_TARGET_PREFIX + "externalId";
      if (/admiss/.test(h)) return cfLike(/admiss/i) || suggestTarget(header);
      if (/afastamento/.test(h) && /^(inicio|data inicio)/.test(h)) {
        return cfLike(/ini.*afast/i) || suggestTarget(header);
      }
      if (/afastamento/.test(h) && /^(fim|final|data fim)/.test(h)) {
        return cfLike(/fim.*afast/i) || suggestTarget(header);
      }
      return suggestTarget(header);
    };
  }, [cfTargets, suggestTarget]);

  // Ao escolher arquivo (modos com de→para: Employer e mapeado), lê os cabeçalhos
  // e pré-sugere o mapeamento. Trocar de modo refaz as sugestões do zero.
  const usesColumnMapping = siteMode === "mapped" || siteMode === "employer";
  const lastMappingModeRef = useRef(siteMode);
  useEffect(() => {
    if (!usesColumnMapping || !file) {
      setHeaders([]);
      return;
    }
    const modeChanged = lastMappingModeRef.current !== siteMode;
    lastMappingModeRef.current = siteMode;
    const suggest = siteMode === "employer" ? suggestEmployerTarget : suggestTarget;
    let alive = true;
    readHeaders(file, sheet || undefined)
      .then((hs) => {
        if (!alive) return;
        setHeaders(hs);
        setMapping((prev) => {
          const next: Record<string, string> = {};
          // Preserva escolha já feita; se ainda vazia, (re)sugere — útil quando os
          // campos customizáveis carregam depois dos cabeçalhos.
          for (const h of hs) next[h] = !modeChanged && prev[h] ? prev[h] : suggest(h);
          return next;
        });
      })
      .catch((e) => toast.error((e as Error).message));
    return () => {
      alive = false;
    };
  }, [file, sheet, siteMode, usesColumnMapping, suggestTarget, suggestEmployerTarget]);

  // Abas do arquivo: sugere a primeira que parece tabela (pula capa/resumo).
  useEffect(() => {
    if (!file) {
      setSheets([]);
      setSheet("");
      return;
    }
    let alive = true;
    listSheets(file)
      .then(({ names, suggested }) => {
        if (!alive) return;
        setSheets(names);
        setSheet(suggested);
      })
      .catch(() => {
        if (!alive) return;
        setSheets([]);
        setSheet("");
      });
    return () => {
      alive = false;
    };
  }, [file]);

  const importScope = useUserScope();
  const sitesQuery = useQuery({
    queryKey: ["sites"],
    queryFn: () => argusApi.listSites(),
    staleTime: 5 * 60 * 1000,
  });
  const sites = importScope
    .filterSites(sitesQuery.data ?? [], importActiveProfile)
    .slice()
    .sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", "pt-BR"));

  // Regras (teams) do cliente ativo: do site escolhido (modo site único) ou todas do ambiente.
  const teamSiteFilter = siteMode === "single" ? siteId || null : null;
  const teamsQuery = useQuery({
    queryKey: ["import-teams", importActiveProfile, teamSiteFilter],
    queryFn: () => argusApi.listAllTeams({ siteId: teamSiteFilter }),
    staleTime: 5 * 60 * 1000,
  });
  const teams = (teamsQuery.data ?? []).slice().sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", "pt-BR"));
  // Coluna da planilha mapeada para "Regra · Nome" (prevalece sobre a regra fixa).
  const teamHeader = usesColumnMapping
    ? Object.entries(mapping).find(([, tgt]) => tgt === TEAM_NAME_TARGET)?.[0]
    : undefined;

  /**
   * Inclui as pessoas importadas (criadas/atualizadas) nas regras: a fixa escolhida
   * na tela ou a da coluna "Regra · Nome" de cada linha e, no modo Employer, as
   * regras vinculadas ao site resolvido para a linha. Resolve o nome no ambiente
   * da linha e envia em lotes; falhas não desfazem a importação.
   */
  const includeInTeams = async (
    results: { res: IdentityImportResult; env: string | null }[],
    fileName: string,
    fixedTeam: { teamId: string; name: string } | null,
    siteTeams: Map<string, { teamId: string; name: string }[]>,
  ): Promise<ImportTeamSummary[]> => {
    type Bucket = { name: string; env: string | null; ids: Set<string>; teamId?: string | null };
    const buckets = new Map<string, Bucket>();
    for (const { res, env } of results) {
      for (const row of res.rows) {
        if (!row.identityId || !/^(Created|Updated)$/i.test(row.action)) continue;
        const name = (row.regra ?? "").trim() || fixedTeam?.name || "";
        if (name) {
          const key = `${env ?? ""}|${normKey(name)}`;
          const b = buckets.get(key) ?? { name, env, ids: new Set<string>(), teamId: !row.regra?.trim() && fixedTeam ? fixedTeam.teamId : undefined };
          b.ids.add(row.identityId);
          buckets.set(key, b);
        }
        // Regras do site da Employer (teamId conhecido: não precisa resolver pelo nome).
        for (const tm of siteTeams.get(row.employerSiteId ?? "") ?? []) {
          const key = `${env ?? ""}|id:${tm.teamId}`;
          const b = buckets.get(key) ?? { name: tm.name, env, ids: new Set<string>(), teamId: tm.teamId };
          b.ids.add(row.identityId);
          buckets.set(key, b);
        }
      }
    }
    const out: ImportTeamSummary[] = [];
    for (const b of buckets.values()) {
      const summary: ImportTeamSummary = { name: b.name, environment: b.env, requested: b.ids.size, added: 0 };
      try {
        let id = b.teamId ?? "";
        if (!id) {
          const found = (await argusApi.listTeams({ name: b.name, take: 200, environment: b.env ?? undefined })).filter((x) => !x.isDeleted);
          const exact = found.filter((x) => normKey(x.name) === normKey(b.name));
          const pick = exact.length === 1 ? exact[0] : found.length === 1 ? found[0] : undefined;
          if (!pick) {
            summary.unresolved = true;
            out.push(summary);
            continue;
          }
          id = pick.teamId;
        }
        summary.teamId = id;
        const ids = [...b.ids];
        for (let i = 0; i < ids.length; i += 100) {
          const chunk = ids.slice(i, i + 100);
          await argusApi.addTeamMembers(id, {
            identityIds: chunk,
            reason: `Importação ${fileName}`,
            environment: b.env ?? undefined,
          });
          summary.added += chunk.length;
        }
      } catch (e) {
        summary.error = e instanceof ArgusApiError ? e.message : (e as Error).message;
      }
      out.push(summary);
    }
    return out;
  };

  const importMut = useMutation({
    mutationFn: async ({ file: f, selection }: { file: File; selection?: number[] }) => {
      let groups: PreparedGroup[];
      if (selection?.length && lastPrepared) {
        // Importar selecionados: usa os MESMOS arquivos preparados na simulação.
        groups = lastPrepared;
      } else if (siteMode === "mapped" || siteMode === "employer") {
        // Aplica o mapeamento coluna→campo definido na tela (Employer e mapeado). O tipo de trabalhador
        // padrão só é injetado quando a planilha não trouxer o tipo.
        const defaultWorkerTypeCode =
          workerTypes.find((w) => w.id === defaultWorkerTypeId)?.name ?? "";
        // Catálogo COMPLETO de sites do ClearID (nome normalizado → siteId) para o
        // alvo "Site · Nome (ClearID)"; o backend valida o acesso ao site.
        const clearIdSiteMap = new Map(
          (sitesQuery.data ?? []).map((s) => [(s.name ?? "").trim().toLowerCase(), s.siteId] as const),
        );
        // Alvo "Cliente · Nome": catálogo de sites e tipos de trabalhador de CADA
        // cliente citado na planilha (só os que o usuário pode usar).
        const clientHeader = Object.entries(mapping).find(([, tgt]) => tgt === CLIENT_NAME_TARGET)?.[0];
        const clients = importScope.visibleProfiles.map((p) => ({ code: p.code, label: p.label }));
        const siteMapByClient = new Map<string, Map<string, string>>();
        const workerTypesByClient = new Map<string, typeof workerTypes>();
        if (clientHeader) {
          const names = await readDistinctValues(f, clientHeader, sheet || undefined);
          const norm = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
          const codes = [...new Set(names.map((n) => clients.find((c) => norm(c.code) === norm(n) || norm(c.label) === norm(n))?.code).filter((c): c is string => Boolean(c)))];
          await Promise.all(
            codes.map(async (code) => {
              const list = await argusApi.listSites(code);
              siteMapByClient.set(code, new Map(list.map((s) => [(s.name ?? "").trim().toLowerCase(), s.siteId] as const)));
            }),
          );
          if (codes.length) {
            const { data: wts } = await supabase
              .from("worker_types")
              .select("id, name, code, name_i18n, argus_worker_type_code, profile")
              .in("profile", codes)
              .eq("is_active", true);
            for (const w of wts ?? []) {
              const arr = workerTypesByClient.get(w.profile) ?? [];
              arr.push(w);
              workerTypesByClient.set(w.profile, arr);
            }
          }
        }
        const r = await applyColumnMapping(f, mapping, employerMap, {
          defaultWorkerTypeCode,
          defaultWorkerTypeId,
          clearIdSiteMap,
          workerTypes,
          sheet: sheet || undefined,
          clients,
          activeClient: importActiveProfile,
          siteMapByClient,
          workerTypesByClient,
        });
        if (r.unresolved > 0) {
          toast.warning(t("import.employer.unresolved", { count: r.unresolved, total: r.total }));
        }
        if (r.unresolvedClients > 0) {
          toast.warning(t("import.client.unresolved", { count: r.unresolvedClients, names: r.unknownClients.join(", ") || "—" }));
        }
        groups = r.groups;
      } else {
        // Injeta o site escolhido na coluna `siteId` de todas as linhas.
        const prepared = await withSiteId(f, siteId, sheet || undefined);
        groups = [{ client: null, label: "", file: prepared, origRows: [] }];
      }
      if (!selection?.length) setLastPrepared(groups);

      // Uma importação por cliente (ambiente). Resultados somados; a linha volta a
      // ter o número da planilha original e o nome do cliente.
      const runOne = async (g: PreparedGroup): Promise<IdentityImportResult | null> => {
        let rowNumbers: number[] | undefined;
        if (selection?.length) {
          const wanted = new Set(selection);
          rowNumbers = g.origRows.length
            ? g.origRows.map((orig, i) => (wanted.has(orig) ? i + 2 : -1)).filter((n) => n > 0)
            : selection;
          if (!rowNumbers.length) return null;
        }
        const env = g.client ?? undefined;
        // Processamento ASSÍNCRONO (background) + polling — evita timeout de gateway.
        const jobId = await argusApi.startImportAsync(
          g.file,
          rowNumbers
            ? { dryRun: false, updateAfastamentoOnly: afastamentoOnly, importMode: "all", rowNumbers, environment: env }
            : {
                dryRun,
                updateAfastamentoOnly: afastamentoOnly,
                maxRows: Number(batchSize) > 0 ? Number(batchSize) : null,
                importMode: afastamentoOnly ? "all" : importMode,
                environment: env,
              },
        );
        // Até ~20 min (600 × 2s), suficiente para lotes grandes.
        for (let i = 0; i < 600; i++) {
          await new Promise((r) => setTimeout(r, 2000));
          const job = await argusApi.getImportJob(jobId, env);
          if (job.status === "Completed") {
            if (!job.result) throw new ArgusApiError({ status: 0, message: "Job sem resultado." });
            const res = job.result;
            if (g.origRows.length || g.label || g.teamNames || g.employerSiteIds) {
              res.rows = res.rows.map((row) => ({
                ...row,
                rowNumber: g.origRows.length ? (g.origRows[row.rowNumber - 2] ?? row.rowNumber) : row.rowNumber,
                ...(g.label ? { cliente: g.label } : {}),
                ...(g.teamNames ? { regra: g.teamNames[row.rowNumber - 2] ?? "" } : {}),
                ...(g.employerSiteIds ? { employerSiteId: g.employerSiteIds[row.rowNumber - 2] ?? "" } : {}),
              }));
            }
            return res;
          }
          if (job.status === "Failed") {
            throw new ArgusApiError({ status: 0, message: job.error ?? "Falha na importação." });
          }
        }
        throw new ArgusApiError({ status: 0, message: "Tempo excedido aguardando a importação." });
      };
      const results: IdentityImportResult[] = [];
      // Ambiente (cliente) de cada resultado, para resolver/incluir na regra certa.
      const resultEnvs: { res: IdentityImportResult; env: string | null }[] = [];
      for (const g of groups) {
        const res = await runOne(g);
        if (res) {
          results.push(res);
          resultEnvs.push({ res, env: g.client });
        }
      }
      if (!results.length) throw new ArgusApiError({ status: 0, message: "Nenhuma linha a importar." });
      // Inclusão nas regras só na importação real (a simulação não cria identidades).
      const fixedTeam = teamHeader ? null : teams.find((x) => x.teamId === teamId) ?? null;
      // Modo Employer: regras vinculadas aos sites da Employer, por linha.
      const siteTeams = siteMode === "employer" ? employerSiteTeams : new Map<string, { teamId: string; name: string }[]>();
      const wantsTeams = Boolean(teamHeader || fixedTeam || siteTeams.size);
      const isDry = !selection?.length && dryRun;
      const teamSummaries = wantsTeams && !isDry ? await includeInTeams(resultEnvs, f.name, fixedTeam, siteTeams) : undefined;
      if (results.length === 1) return { ...results[0], ...(teamSummaries ? { teams: teamSummaries } : {}) };
      const sum = (k: "totalRows" | "created" | "updated" | "skipped" | "failed") => results.reduce((n, r) => n + (r[k] ?? 0), 0);
      const merged: IdentityImportResult = {
        ...results[0],
        environment: results.map((r) => r.environment).join(", "),
        totalRows: sum("totalRows"),
        created: sum("created"),
        updated: sum("updated"),
        skipped: sum("skipped"),
        failed: sum("failed"),
        alreadyImported: results.reduce((n, r) => n + (r.alreadyImported ?? 0), 0),
        unchanged: results.reduce((n, r) => n + (r.unchanged ?? 0), 0),
        notProcessed: results.reduce((n, r) => n + (r.notProcessed ?? 0), 0),
        rows: results.flatMap((r) => r.rows).sort((a, b) => a.rowNumber - b.rowNumber),
        ...(teamSummaries ? { teams: teamSummaries } : {}),
      };
      return merged;
    },
    onSuccess: (r) => {
      setResult(r);
      setSelectedRows(new Set());
      const msg = t("import.toast.done", {
        created: r.created,
        updated: r.updated,
        skipped: r.skipped,
        failed: r.failed,
      });
      if (r.failed > 0) toast.warning(msg);
      else toast.success(msg);
      for (const tm of r.teams ?? []) {
        if (tm.unresolved) toast.warning(t("import.team.unresolved", { name: tm.name }));
        else if (tm.error) toast.error(t("import.team.error", { name: tm.name, message: tm.error }));
        else toast.success(t("import.team.added", { name: tm.name, count: tm.added }));
      }
    },
    onError: (e) => {
      const message = e instanceof ArgusApiError ? e.message : (e as Error).message;
      toast.error(t("import.toast.error", { message }));
    },
  });

  const selectFile = (f: File | null) => {
    setFile(f);
    setResult(null);
    setLastPrepared(null);
    setSelectedRows(new Set());
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) =>
    selectFile(e.target.files?.[0] ?? null);

  const drop = useFileDrop({
    accept: ACCEPT,
    disabled: importMut.isPending,
    onFiles: (files) => {
      selectFile(files[0] ?? null);
      setInputFiles(inputRef.current, files);
    },
  });

  // No modo mapeado, o site precisa ser resolvível: por Código/Nome (Employer)
  // ou por uma coluna mapeada diretamente para o siteId nativo.
  const mappedHasSite = useMemo(
    () =>
      Object.values(mapping).some(
        (tgt) =>
          tgt === EMPLOYER_CODE_TARGET ||
          tgt === EMPLOYER_NAME_TARGET ||
          tgt === CLEARID_SITE_NAME_TARGET ||
          tgt === NATIVE_TARGET_PREFIX + "siteId",
      ),
    [mapping],
  );

  // Afastamento mapeado sem o motivo: a importação rejeita as linhas com data de
  // afastamento e sem motivo (regra do backend) — avisa já no mapeamento.
  const mappedAfastamentoSemMotivo = useMemo(() => {
    const cfs = Object.values(mapping)
      .filter((t) => t.startsWith(CF_TARGET_PREFIX))
      .map((t) => t.slice(CF_TARGET_PREFIX.length).toLowerCase());
    const hasDate = cfs.some((n) => n.includes("afastamento") && !n.includes("motivo") && !n.includes("obs"));
    const hasMotivo = cfs.some((n) => n.includes("motivo") && n.includes("afastamento"));
    return hasDate && !hasMotivo;
  }, [mapping]);

  const onSubmit = () => {
    if (!file) return;
    if (siteMode === "single" && !siteId) return;
    if (usesColumnMapping && (!headers.length || !mappedHasSite)) return;
    importMut.mutate({ file });
  };

  // Baixa o relatório detalhado dos erros/avisos da última importação.
  const downloadErrorReport = () => {
    if (!result) return;
    const csv = buildErrorReport(result);
    // BOM para o Excel abrir com acentuação correta.
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `erros-importacao-${(result.fileName ?? "import").replace(/\.[^.]+$/, "")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t("import.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("import.subtitle")}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("import.file.title")}</CardTitle>
          <CardDescription>{t("import.file.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div
            {...drop.zoneProps}
            className={cn("space-y-2 rounded-md", drop.dragging && DROP_ACTIVE_CLASS)}
          >
            <Label htmlFor="file">{t("import.file.label")}</Label>
            <Input
              ref={inputRef}
              id="file"
              type="file"
              accept={ACCEPT}
              onChange={onPick}
              disabled={importMut.isPending}
            />
            <p className="text-xs text-muted-foreground">{t("fileDrop.hint")}</p>
            {file && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <FileSpreadsheet className="h-4 w-4" />
                {file.name} · {(file.size / 1024).toFixed(1)} KB
              </p>
            )}
            {file && sheets.length > 1 && (
              <div className="space-y-2">
                <Label htmlFor="sheet">{t("import.sheet.label")}</Label>
                <Select value={sheet} onValueChange={setSheet} disabled={importMut.isPending}>
                  <SelectTrigger id="sheet" className="w-full sm:w-80">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sheets.map((n) => (
                      <SelectItem key={n} value={n}>
                        {n}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="siteMode">{t("import.siteMode.label")}</Label>
            <Select
              value={siteMode}
              onValueChange={(v) => setSiteMode(v as "single" | "employer" | "mapped")}
              disabled={importMut.isPending}
            >
              <SelectTrigger id="siteMode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="single">{t("import.siteMode.single")}</SelectItem>
                <SelectItem value="employer">{t("import.siteMode.employer")}</SelectItem>
                <SelectItem value="mapped">{t("import.siteMode.mapped")}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {siteMode === "single" ? (
            <div className="space-y-2">
              <Label htmlFor="site">{t("import.site.label")}</Label>
              <Select value={siteId} onValueChange={setSiteId} disabled={importMut.isPending || sitesQuery.isLoading}>
                <SelectTrigger id="site">
                  <SelectValue placeholder={sitesQuery.isLoading ? t("import.site.loading") : t("import.site.placeholder")} />
                </SelectTrigger>
                <SelectContent>
                  {sites.map((s) => (
                    <SelectItem key={s.siteId} value={s.siteId}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{t("import.site.hint")}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {siteMode === "employer" && (
                <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  {t("import.employer.hint", { count: employerSitesQuery.data?.length ?? 0 })}
                </p>
              )}
              <Label>{t("import.map.title")}</Label>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">{t("import.map.saved")}</Label>
                  <div className="flex gap-2">
                    <Select
                      value={selectedMappingId}
                      onValueChange={loadMapping}
                      disabled={importMut.isPending || (mappingsQuery.data ?? []).length === 0}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder={t("import.map.savedPlaceholder")} />
                      </SelectTrigger>
                      <SelectContent>
                        {(mappingsQuery.data ?? []).map((m) => (
                          <SelectItem key={m.id} value={m.id}>
                            {m.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {selectedMappingId && (
                      <Button
                        variant="outline"
                        size="icon"
                        className="shrink-0 text-muted-foreground hover:text-destructive"
                        onClick={() => deleteMapping.mutate(selectedMappingId)}
                        disabled={deleteMapping.isPending}
                        title={t("common.delete")}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">
                    {t("import.map.defaultWorkerType")}
                  </Label>
                  <Select
                    value={defaultWorkerTypeId || NO_WT}
                    onValueChange={(v) => setDefaultWorkerTypeId(v === NO_WT ? "" : v)}
                    disabled={importMut.isPending}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NO_WT}>{t("import.map.noDefaultWorkerType")}</SelectItem>
                      {workerTypes.map((w) => (
                        <SelectItem key={w.id} value={w.id}>
                          {pickLang(w.name_i18n) || w.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {!file ? (
                <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  {t("import.map.pickFirst")}
                </p>
              ) : headers.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("common.loading")}</p>
              ) : (
                <>
                  <div className="overflow-x-auto rounded-md border">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t("import.map.column")}</TableHead>
                          <TableHead>{t("import.map.target")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {headers.map((h) => (
                          <TableRow key={h}>
                            <TableCell className="font-medium">{h}</TableCell>
                            <TableCell>
                              <Select
                                value={mapping[h] || IGNORE}
                                onValueChange={(v) => setMapping((m) => ({ ...m, [h]: v }))}
                                disabled={importMut.isPending}
                              >
                                <SelectTrigger className="w-full">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value={IGNORE}>{t("import.map.ignore")}</SelectItem>
                                  <SelectItem value={EMPLOYER_CODE_TARGET}>
                                    {t("import.map.employerCode")}
                                  </SelectItem>
                                  <SelectItem value={EMPLOYER_NAME_TARGET}>
                                    {t("import.map.employerName")}
                                  </SelectItem>
                                  <SelectItem value={CLEARID_SITE_NAME_TARGET}>
                                    {t("import.map.clearIdSiteName")}
                                  </SelectItem>
                                  <SelectItem value={CLIENT_NAME_TARGET}>
                                    {t("import.map.clientName")}
                                  </SelectItem>
                                  <SelectItem value={TEAM_NAME_TARGET}>
                                    {t("import.map.teamName")}
                                  </SelectItem>
                                  <SelectItem value={WORKER_TYPE_TARGET}>
                                    {t("import.map.workerType")}
                                  </SelectItem>
                                  {NATIVE_TARGETS.map((n) => (
                                    <SelectItem key={n.key} value={NATIVE_TARGET_PREFIX + n.key}>
                                      {n.label}
                                    </SelectItem>
                                  ))}
                                  {cfTargets.map((c) => (
                                    <SelectItem key={c.name} value={CF_TARGET_PREFIX + c.name}>
                                      {c.label} · {c.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                  {!mappedHasSite && (
                    <p className="text-xs text-[var(--rm-inactive-ink)]">{t("import.map.needSite")}</p>
                  )}
                  {mappedAfastamentoSemMotivo && (
                    <p className="text-xs text-[var(--rm-inactive-ink)]">{t("import.map.needMotivo")}</p>
                  )}
                  <div className="flex items-end gap-2">
                    <div className="flex-1 space-y-1.5">
                      <Label htmlFor="mapName" className="text-xs text-muted-foreground">
                        {t("import.map.nameLabel")}
                      </Label>
                      <Input
                        id="mapName"
                        value={mappingName}
                        onChange={(e) => setMappingName(e.target.value)}
                        placeholder={t("import.map.namePlaceholder")}
                        disabled={importMut.isPending}
                      />
                    </div>
                    <Button
                      variant="outline"
                      onClick={() => saveMapping.mutate()}
                      disabled={saveMapping.isPending || !mappingName.trim()}
                    >
                      <Save className="mr-1 h-4 w-4" />
                      {t("import.map.save")}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">{t("import.map.hint")}</p>
                </>
              )}
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-[320px_1fr] sm:items-start">
            <div className="space-y-1.5">
              <Label htmlFor="team">{t("import.team.label")}</Label>
              <Select
                value={teamHeader ? NO_TEAM : teamId || NO_TEAM}
                onValueChange={(v) => setTeamId(v === NO_TEAM ? "" : v)}
                disabled={importMut.isPending || teamsQuery.isLoading || Boolean(teamHeader)}
              >
                <SelectTrigger id="team">
                  <SelectValue placeholder={teamsQuery.isLoading ? t("import.team.loading") : t("import.team.none")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TEAM}>{t("import.team.none")}</SelectItem>
                  {teams.map((tm) => (
                    <SelectItem key={tm.teamId} value={tm.teamId}>{tm.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1 text-xs text-muted-foreground sm:pt-7">
              <p>{teamHeader ? t("import.team.fromColumn", { column: teamHeader }) : t("import.team.hint")}</p>
              {siteMode === "employer" && employerSiteTeams.size > 0 && (
                <p>{t("import.employer.siteTeams", { count: employerSiteTeams.size })}</p>
              )}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-[180px_1fr] sm:items-start">
            <div className="space-y-1.5">
              <Label htmlFor="batchSize">{t("import.batch.label")}</Label>
              <Input
                id="batchSize"
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                value={batchSize}
                onChange={(e) => setBatchSize(e.target.value.replace(/[^\d]/g, ""))}
                placeholder={t("import.batch.placeholder")}
                disabled={importMut.isPending}
              />
            </div>
            <p className="text-xs text-muted-foreground sm:pt-7">{t("import.batch.hint")}</p>
          </div>

          <div className="grid gap-3 sm:grid-cols-[220px_1fr] sm:items-start">
            <div className="space-y-1.5">
              <Label>{t("import.mode.label")}</Label>
              <Select
                value={afastamentoOnly ? "all" : importMode}
                onValueChange={(v) => setImportMode(v as "all" | "new" | "changed")}
                disabled={importMut.isPending || afastamentoOnly}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t("import.mode.all")}</SelectItem>
                  <SelectItem value="new">{t("import.mode.new")}</SelectItem>
                  <SelectItem value="changed">{t("import.mode.changed")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground sm:pt-7">
              {afastamentoOnly ? t("import.mode.disabledHint") : t(`import.mode.hint.${importMode}`)}
            </p>
          </div>

          <label className="flex cursor-pointer items-start gap-3">
            <Switch checked={dryRun} onCheckedChange={setDryRun} disabled={importMut.isPending} />
            <span className="space-y-1">
              <span className="block text-sm font-medium text-foreground">{t("import.dryRun.label")}</span>
              <span className="block text-xs text-muted-foreground">{t("import.dryRun.hint")}</span>
            </span>
          </label>

          <label className="flex cursor-pointer items-start gap-3">
            <Switch
              checked={afastamentoOnly}
              onCheckedChange={setAfastamentoOnly}
              disabled={importMut.isPending}
            />
            <span className="space-y-1">
              <span className="block text-sm font-medium text-foreground">
                {t("import.afastamentoOnly.label")}
              </span>
              <span className="block text-xs text-muted-foreground">
                {t("import.afastamentoOnly.hint")}
              </span>
            </span>
          </label>

          <div className="flex items-center gap-3">
            <Button
              onClick={onSubmit}
              disabled={
                !file ||
                (siteMode === "single" && !siteId) ||
                (usesColumnMapping && (!headers.length || !mappedHasSite)) ||
                importMut.isPending
              }
            >
              {importMut.isPending ? (
                <>
                  <Loader2 className="mr-1 h-4 w-4 animate-spin" /> {t("import.running")}
                </>
              ) : (
                <>
                  <Upload className="mr-1 h-4 w-4" /> {dryRun ? t("import.simulate") : t("import.execute")}
                </>
              )}
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">{t("import.columnsHint")}</p>
        </CardContent>
      </Card>

      {result && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              {result.failed > 0 ? (
                <AlertTriangle className="h-4 w-4 text-[var(--rm-inactive-ink)]" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
              )}
              {result.dryRun ? t("import.result.simTitle") : t("import.result.title")}
            </CardTitle>
            <CardDescription>
              {result.fileName} · {result.environment}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Stat value={result.totalRows} label={t("import.stat.total")} />
              <Stat value={result.created} label={t("import.stat.created")} tone="active" />
              <Stat value={result.updated} label={t("import.stat.updated")} tone="brand" />
              <Stat value={result.skipped} label={t("import.stat.skipped")} />
              <Stat value={result.failed} label={t("import.stat.failed")} tone={result.failed > 0 ? "inactive" : undefined} />
            </div>

            {(result.skipExisting || result.maxRows || (result.unchanged ?? 0) > 0) && (
              <div className="space-y-1 rounded-lg border bg-muted/40 p-3 text-sm text-foreground">
                {result.skipExisting && (
                  <p>{t("import.batch.alreadyImported", { count: result.alreadyImported ?? 0 })}</p>
                )}
                {(result.unchanged ?? 0) > 0 && (
                  <p>{t("import.batch.unchanged", { count: result.unchanged ?? 0 })}</p>
                )}
                {result.limitReached ? (
                  <p className="font-medium">
                    {t("import.batch.limitReached", {
                      max: result.maxRows ?? 0,
                      rest: result.notProcessed ?? 0,
                    })}
                  </p>
                ) : result.maxRows ? (
                  <p>{t("import.batch.allDone")}</p>
                ) : null}
              </div>
            )}

            {result.dryRun && (
              <ImportRowsPicker
                result={result}
                selected={selectedRows}
                onChange={setSelectedRows}
                busy={importMut.isPending}
                canImport={!!lastPrepared && !!file}
                onImport={() =>
                  file &&
                  importMut.mutate({ file, selection: [...selectedRows].sort((a, b) => a - b) })
                }
              />
            )}

            {(() => {
              const issues = result.rows.filter(rowHasIssue);
              if (issues.length === 0) {
                return (
                  <div className="flex items-center gap-2 rounded-lg border border-[var(--success)]/30 bg-[var(--success)]/5 p-3 text-sm text-foreground">
                    <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                    {t("import.errors.none")}
                  </div>
                );
              }
              return (
                <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 font-medium text-destructive">
                      <AlertTriangle className="h-4 w-4" />
                      {t("import.errors.title", { count: issues.length })}
                    </span>
                    <Button variant="outline" size="sm" onClick={downloadErrorReport}>
                      <Download className="mr-1 h-4 w-4" />
                      {t("import.errors.download")}
                    </Button>
                  </div>
                  <ul className="max-h-64 space-y-2 overflow-y-auto text-sm">
                    {issues.map((r) => (
                      <li key={r.rowNumber} className="border-b border-destructive/10 pb-1.5 last:border-0">
                        <div className="flex items-center gap-2">
                          <Badge variant={actionTone(r.action).variant}>{actionTone(r.action).label}</Badge>
                          <span className="text-xs text-muted-foreground">
                            {t("import.col.row")} {r.rowNumber}
                          </span>
                          <span className="font-medium text-foreground">
                            {r.displayName || r.externalId || r.email || "—"}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {r.messages.length ? r.messages.join(" · ") : "—"}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}

            {(result.teams?.length ?? 0) > 0 && (
              <div className="space-y-1 rounded-lg border border-[var(--rm-line)] bg-[var(--rm-panel-2)] p-3 text-sm">
                <span className="font-medium text-foreground">{t("import.team.resultTitle")}</span>
                {result.teams!.map((tm) => (
                  <p key={`${tm.environment ?? ""}|${tm.name}`} className="text-muted-foreground">
                    {tm.unresolved
                      ? t("import.team.unresolved", { name: tm.name })
                      : tm.error
                        ? t("import.team.error", { name: tm.name, message: tm.error })
                        : t("import.team.added", { name: tm.name, count: tm.added })}
                    {tm.environment ? ` · ${tm.environment}` : ""}
                  </p>
                ))}
              </div>
            )}
            {result.dryRun && (teamHeader || teamId || (siteMode === "employer" && employerSiteTeams.size > 0)) && (
              <p className="text-xs text-muted-foreground">{t("import.team.dryRunHint")}</p>
            )}

            {result.unknownColumns.length > 0 && (
              <div className="rounded-lg border border-[var(--rm-line)] bg-[var(--rm-panel-2)] p-3 text-sm">
                <span className="font-medium text-foreground">{t("import.unknownColumns")}</span>{" "}
                <span className="text-muted-foreground">{result.unknownColumns.join(", ")}</span>
              </div>
            )}

            {result.detectedColumns.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {result.detectedColumns.map((c) => (
                  <Badge key={c} variant="outline" className="font-normal">{c}</Badge>
                ))}
              </div>
            )}

            <div className="overflow-x-auto rounded-lg border border-[var(--rm-line)]">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-14">{t("import.col.row")}</TableHead>
                    <TableHead className="w-28">{t("import.col.action")}</TableHead>
                    <TableHead>{t("import.col.identity")}</TableHead>
                    <TableHead className="w-16 text-right">{t("import.col.custom")}</TableHead>
                    <TableHead>{t("import.col.messages")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.rows.map((r) => {
                    const tone = actionTone(r.action);
                    return (
                      <TableRow key={r.rowNumber}>
                        <TableCell className="tabular-nums text-muted-foreground">{r.rowNumber}</TableCell>
                        <TableCell>
                          <Badge variant={tone.variant}>{tone.label}</Badge>
                        </TableCell>
                        <TableCell>
                          <div className="text-sm text-foreground">{r.displayName || r.email || r.externalId || "—"}</div>
                          <div className="text-xs text-muted-foreground">
                            {[r.cliente && `cliente: ${r.cliente}`, r.email, r.externalId && `ext: ${r.externalId}`].filter(Boolean).join(" · ") || "—"}
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">
                          {r.customFieldsSet ?? 0}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {r.messages.length ? r.messages.join(" ") : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Stat({
  value,
  label,
  tone,
}: {
  value: number;
  label: string;
  tone?: "active" | "inactive" | "brand";
}) {
  const color =
    tone === "active"
      ? "var(--rm-active-ink)"
      : tone === "inactive"
        ? "var(--rm-inactive-ink)"
        : tone === "brand"
          ? "var(--rm-brand-ink)"
          : "var(--foreground)";
  return (
    <div className="rounded-lg border border-[var(--rm-line)] bg-[var(--rm-panel)] p-3">
      <div className="text-2xl font-semibold tabular-nums" style={{ color }}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </div>
  );
}

/**
 * Registros da simulação: filtro por situação, seleção individual ou de todos os
 * visíveis e "importar selecionados" (reaproveita o arquivo preparado na simulação).
 */
function ImportRowsPicker({
  result,
  selected,
  onChange,
  busy,
  canImport,
  onImport,
}: {
  result: IdentityImportResult;
  selected: Set<number>;
  onChange: (next: Set<number>) => void;
  busy: boolean;
  canImport: boolean;
  onImport: () => void;
}) {
  const { t } = useT();
  const [filter, setFilter] = useState<"all" | RowKind>("all");
  const kinds: RowKind[] = ["new", "changed", "unchanged", "skipped", "issue"];
  const counts = useMemo(() => {
    const c: Record<RowKind, number> = { new: 0, changed: 0, unchanged: 0, skipped: 0, issue: 0 };
    for (const r of result.rows) c[rowKind(r)]++;
    return c;
  }, [result.rows]);
  const visible = useMemo(
    () => (filter === "all" ? result.rows : result.rows.filter((r) => rowKind(r) === filter)),
    [result.rows, filter],
  );
  // Linhas com problema (sem chave, falha) não são selecionáveis.
  const selectable = visible.filter((r) => rowKind(r) !== "issue");
  const allVisibleSelected = selectable.length > 0 && selectable.every((r) => selected.has(r.rowNumber));
  const toggleAllVisible = (on: boolean) => {
    const next = new Set(selected);
    for (const r of selectable) {
      if (on) next.add(r.rowNumber);
      else next.delete(r.rowNumber);
    }
    onChange(next);
  };
  const toggle = (rowNumber: number, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(rowNumber);
    else next.delete(rowNumber);
    onChange(next);
  };
  const tone: Record<RowKind, string> = {
    new: "border-[var(--success)]/40 text-[var(--success)]",
    changed: "border-[var(--rm-brand)]/40 text-[var(--rm-brand-ink)]",
    unchanged: "text-muted-foreground",
    skipped: "text-muted-foreground",
    issue: "border-destructive/40 text-destructive",
  };

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-foreground">{t("import.rows.title")}</p>
          <p className="text-xs text-muted-foreground">{t("import.rows.hint")}</p>
        </div>
        <Button onClick={onImport} disabled={busy || !canImport || selected.size === 0}>
          {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Upload className="mr-1 h-4 w-4" />}
          {t("import.rows.importSelected", { count: selected.size })}
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {(["all", ...kinds] as const).map((k) => (
          <Button
            key={k}
            type="button"
            size="sm"
            variant={filter === k ? "default" : "outline"}
            onClick={() => setFilter(k)}
          >
            {t(`import.rows.filter.${k}`)} ({k === "all" ? result.rows.length : counts[k]})
          </Button>
        ))}
      </div>

      <div className="max-h-96 overflow-auto rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  checked={allVisibleSelected}
                  onCheckedChange={(v) => toggleAllVisible(v === true)}
                  disabled={busy || selectable.length === 0}
                  aria-label={t("import.rows.selectAll")}
                />
              </TableHead>
              <TableHead className="w-16">{t("import.rows.col.row")}</TableHead>
              <TableHead>{t("import.rows.col.name")}</TableHead>
              <TableHead className="hidden md:table-cell">{t("import.rows.col.key")}</TableHead>
              <TableHead>{t("import.rows.col.status")}</TableHead>
              <TableHead className="hidden lg:table-cell">{t("import.rows.col.details")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-6 text-center text-sm text-muted-foreground">
                  {t("import.rows.empty")}
                </TableCell>
              </TableRow>
            ) : (
              visible.map((r) => {
                const k = rowKind(r);
                const details = r.changedFields?.length
                  ? r.changedFields.join(", ")
                  : (r.messages[r.messages.length - 1] ?? "");
                return (
                  <TableRow key={r.rowNumber}>
                    <TableCell>
                      <Checkbox
                        checked={selected.has(r.rowNumber)}
                        onCheckedChange={(v) => toggle(r.rowNumber, v === true)}
                        disabled={busy || k === "issue"}
                        aria-label={`${t("import.rows.col.row")} ${r.rowNumber}`}
                      />
                    </TableCell>
                    <TableCell className="tnum text-xs text-muted-foreground">{r.rowNumber}</TableCell>
                    <TableCell className="max-w-[220px] truncate text-sm">{r.displayName || "—"}</TableCell>
                    <TableCell className="hidden font-mono text-xs text-muted-foreground md:table-cell">
                      {r.externalId || r.email || "—"}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={tone[k]}>
                        {t(`import.rows.kind.${k}`)}
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden max-w-[320px] truncate text-xs text-muted-foreground lg:table-cell" title={details}>
                      {details}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">{t("import.rows.selectedCount", { count: selected.size })}</p>
    </div>
  );
}
