import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { argusApi, ArgusApiError } from "@/lib/argus-client";
import type { ClearIdIdentity } from "@/lib/argus-client";
import { dateLocale, useT } from "@/lib/i18n";
import { DateTimeField } from "@/components/DateTimeField";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

const systemDate = (identity: ClearIdIdentity | null | undefined, key: string): Date | null => {
  const raw = identity?.systemData?.[key];
  if (typeof raw !== "string" || !raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Expiração do controle de acesso (systemData.expirationDateUtc), em horário local. */
export function accessExpirationOf(identity: ClearIdIdentity | null | undefined): Date | null {
  return systemDate(identity, "expirationDateUtc");
}

const fmt = (d: Date) => d.toLocaleString(dateLocale(), { dateStyle: "short", timeStyle: "short" });

/** Date → yyyy-MM-ddTHH:mm na hora local (formato do DateTimeField). */
const toLocalInput = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Diálogo para alterar ou remover a expiração do controle de acesso. */
function AccessExpirationDialog({
  identity,
  expiration,
  syncSiteId,
}: {
  identity: ClearIdIdentity;
  expiration: Date | null;
  syncSiteId?: string | null;
}) {
  const { t } = useT();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = identity.identityId;
  const activation = systemDate(identity, "activationDateUtc");

  const save = useMutation({
    mutationFn: async (expirationUtc: string | null) => {
      await argusApi.setAccessExpiration(id, expirationUtc);
      // Mesma etapa da gravação do cadastro: leva a alteração aos sistemas integrados.
      try {
        await argusApi.synchronizeIdentities([id], syncSiteId);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    },
    onSuccess: (syncError, expirationUtc) => {
      toast.success(t(expirationUtc ? "accessExpiration.saved" : "accessExpiration.removed"));
      if (syncError) toast.warning(t("accessExpiration.syncFail", { error: syncError }));
      qc.invalidateQueries({ queryKey: ["identities"] });
      qc.invalidateQueries({ queryKey: ["identity"] });
      setOpen(false);
    },
    onError: (e) => {
      const err = e as ArgusApiError;
      toast.error(err.message, {
        description: err.traceId ? `TraceId: ${err.traceId}` : undefined,
      });
    },
  });

  const submit = () => {
    const d = value ? new Date(value) : null;
    if (!d || Number.isNaN(d.getTime())) return setError(t("accessExpiration.required"));
    if (activation && d.getTime() <= activation.getTime())
      return setError(t("accessExpiration.afterActivation", { date: fmt(activation) }));
    setError(null);
    save.mutate(d.toISOString());
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (save.isPending) return;
        if (o) {
          setValue(expiration ? toLocalInput(expiration) : "");
          setError(null);
        }
        setOpen(o);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-1 h-6 w-6 align-middle"
          aria-label={t("accessExpiration.edit")}
          title={t("accessExpiration.edit")}
        >
          <Pencil className="h-3.5 w-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("accessExpiration.title")}</DialogTitle>
          <DialogDescription>{t("accessExpiration.desc")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="accessExpirationAt">{t("accessExpiration.field")}</Label>
          <DateTimeField
            id="accessExpirationAt"
            value={value}
            onChange={(v) => {
              setValue(v);
              setError(null);
            }}
            disabled={save.isPending}
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {expiration ? (
            <Button
              type="button"
              variant="destructive"
              disabled={save.isPending}
              onClick={() => save.mutate(null)}
            >
              {t("accessExpiration.remove")}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              disabled={save.isPending}
              onClick={() => setOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={save.isPending} onClick={submit}>
              {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {save.isPending ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Linha do cabeçalho do cadastro com a data de expiração do controle de acesso
 * e o botão para alterá-la ou removê-la.
 */
export function AccessExpirationLine({
  identity,
  syncSiteId,
}: {
  identity: ClearIdIdentity;
  syncSiteId?: string | null;
}) {
  const { t } = useT();
  const expiration = accessExpirationOf(identity);
  const expired = !!expiration && expiration.getTime() < Date.now();
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      <span className="font-medium text-foreground">{t("accessExpiration.label")}</span>{" "}
      <span className={expired ? "font-semibold text-red-600 dark:text-red-400" : undefined}>
        {expiration ? fmt(expiration) : t("accessExpiration.none")}
      </span>
      <AccessExpirationDialog identity={identity} expiration={expiration} syncSiteId={syncSiteId} />
    </p>
  );
}

/** Selo de acesso expirado, no mesmo visual do selo de identidade inativa. */
export function AccessExpiredBadge({ expiration }: { expiration: Date | null }) {
  const { t } = useT();
  if (!expiration || expiration.getTime() >= Date.now()) return null;
  const title = `${t("accessExpiration.expired")} — ${fmt(expiration)}`;
  return (
    <span
      aria-label={title}
      title={title}
      className="inline-flex items-center gap-1.5 rounded-full border-2 border-red-700 bg-red-600 px-2.5 py-1 text-xs font-bold uppercase tracking-wide text-white shadow-sm sm:gap-2 sm:px-3.5 sm:py-1.5 sm:text-sm dark:border-red-400 dark:bg-red-500"
    >
      <span className="inline-block h-2 w-2 rounded-full bg-white ring-2 ring-white/40 sm:h-2.5 sm:w-2.5" />
      {t("accessExpiration.expired")}
    </span>
  );
}
