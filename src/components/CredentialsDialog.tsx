import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { argusApi, ArgusApiError, getAccountId, useSystemObjectId } from "@/lib/argus-client";
import type { CredentialUpsert } from "@/lib/argus-client";
import { dateLocale, useT } from "@/lib/i18n";
import { DatePickerField } from "@/components/DatePickerField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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

function fmtDate(v?: string | null) {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleDateString(dateLocale());
}

function toIsoOrNull(v: string): string | null {
  if (!v) return null;
  // input type=date returns yyyy-mm-dd
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export interface CredentialsDialogProps {
  identityId: string;
}

export function CredentialsDialog({ identityId }: CredentialsDialogProps) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const systemObjectId = useSystemObjectId();
  const accountId = getAccountId();
  const canQuery = Boolean(systemObjectId && accountId);
  const [formatId, setFormatId] = useState("");
  const [facilityCode, setFacilityCode] = useState("");
  const [cardNumber, setCardNumber] = useState("");
  const [activation, setActivation] = useState("");
  const [expiration, setExpiration] = useState("");
  const qc = useQueryClient();

  const formatsQuery = useQuery({
    queryKey: ["credential-formats", systemObjectId, accountId],
    queryFn: () => argusApi.listCredentialFormats(),
    enabled: open && canQuery,
    staleTime: 5 * 60 * 1000,
  });

  const credsQuery = useQuery({
    queryKey: ["credentials", identityId],
    queryFn: () => argusApi.listCredentials(identityId),
    enabled: open,
  });

  const create = useMutation({
    mutationFn: (data: CredentialUpsert) => argusApi.createCredential(data),
    onSuccess: () => {
      toast.success(t("credentials.toast.created"));
      qc.invalidateQueries({ queryKey: ["credentials", identityId] });
      setFormatId("");
      setFacilityCode("");
      setCardNumber("");
      setActivation("");
      setExpiration("");
    },
    onError: (e) => {
      const err = e as ArgusApiError;
      toast.error(err.message, {
        description: err.traceId ? `TraceId: ${err.traceId}` : undefined,
      });
    },
  });

  const remove = useMutation({
    mutationFn: (credentialId: string) => argusApi.deleteCredential(credentialId),
    onSuccess: () => {
      toast.success(t("credentials.toast.deleted"));
      qc.invalidateQueries({ queryKey: ["credentials", identityId] });
    },
    onError: (e) => {
      const err = e as ArgusApiError;
      toast.error(err.message, {
        description: err.traceId ? `TraceId: ${err.traceId}` : undefined,
      });
    },
  });

  const canSubmit = !!formatId && !!cardNumber.trim() && !create.isPending;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    create.mutate({
      identityId,
      formatId,
      facilityCode: facilityCode.trim() || null,
      cardNumber: cardNumber.trim(),
      activationDateUtc: toIsoOrNull(activation),
      expirationDateUtc: toIsoOrNull(expiration),
    });
  };

  const formatName = (id?: string | null) =>
    formatsQuery.data?.find((f) => f.formatId === id)?.name ?? id ?? "—";

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <KeyRound className="mr-1 h-4 w-4" /> {t("credentials.title")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("credentials.title")}</DialogTitle>
          <DialogDescription>
            {t("credentials.description")}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Label htmlFor="cred-format">{t("credentials.field.format")}</Label>
            <Select
              value={formatId}
              onValueChange={setFormatId}
              disabled={!canQuery || formatsQuery.isLoading || !!formatsQuery.error}
            >
              <SelectTrigger id="cred-format">
                <SelectValue
                  placeholder={
                    !canQuery
                      ? t("credentials.format.placeholderNoConfig")
                      : formatsQuery.isLoading
                      ? t("common.loading")
                      : formatsQuery.error
                      ? t("credentials.format.placeholderError")
                      : (formatsQuery.data ?? []).length === 0
                      ? t("credentials.format.placeholderEmpty")
                      : t("credentials.format.placeholder")
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {(formatsQuery.data ?? []).map((f) => (
                  <SelectItem key={f.formatId} value={f.formatId}>
                    {f.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {formatsQuery.error && (
              <p className="mt-1 text-xs text-destructive">
                {(formatsQuery.error as Error).message}
              </p>
            )}
            {!canQuery && (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("credentials.format.configHint")}
              </p>
            )}
            {canQuery && !formatsQuery.isLoading && !formatsQuery.error && (
              <p className="mt-1 text-xs text-muted-foreground">
                {t("credentials.format.availableCount", {
                  count: (formatsQuery.data ?? []).length,
                })}
              </p>
            )}
          </div>
          <div>
            <Label htmlFor="cred-facility">{t("credentials.field.facilityCode")}</Label>
            <Input
              id="cred-facility"
              value={facilityCode}
              onChange={(e) => setFacilityCode(e.target.value)}
              inputMode="numeric"
            />
          </div>
          <div>
            <Label htmlFor="cred-card">{t("credentials.field.cardNumber")}</Label>
            <Input
              id="cred-card"
              value={cardNumber}
              onChange={(e) => setCardNumber(e.target.value)}
              inputMode="numeric"
              required
            />
          </div>
          <div>
            <Label htmlFor="cred-activation">{t("credentials.field.activation")}</Label>
            <DatePickerField
              id="cred-activation"
              value={activation}
              onChange={setActivation}
              trackExpiration={false}
            />
          </div>
          <div>
            <Label htmlFor="cred-expiration">{t("credentials.field.expiration")}</Label>
            <DatePickerField
              id="cred-expiration"
              value={expiration}
              onChange={setExpiration}
              trackExpiration={false}
            />
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <Button type="submit" disabled={!canSubmit}>
              {create.isPending ? (
                <Loader2 className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <Plus className="mr-1 h-4 w-4" />
              )}
              {t("common.save")}
            </Button>
          </div>
        </form>

        <div className="mt-2">
          <h3 className="mb-2 text-sm font-semibold">{t("credentials.listTitle")}</h3>
          {credsQuery.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </div>
          ) : credsQuery.isError ? (
            <p className="text-sm text-destructive">
              {(credsQuery.error as Error).message}
            </p>
          ) : (credsQuery.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("credentials.emptyState")}</p>
          ) : (
            <div className="max-h-64 overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("common.name")}</TableHead>
                    <TableHead>{t("credentials.col.type")}</TableHead>
                    <TableHead>{t("credentials.col.facility")}</TableHead>
                    <TableHead>{t("credentials.col.card")}</TableHead>
                    <TableHead>{t("credentials.field.activation")}</TableHead>
                    <TableHead>{t("credentials.field.expiration")}</TableHead>
                    <TableHead>{t("common.status")}</TableHead>
                    <TableHead className="w-10"></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(credsQuery.data ?? []).map((c, i) => (
                    <TableRow key={c.credentialId ?? i}>
                      <TableCell>{c.name ?? "—"}</TableCell>
                      <TableCell>{c.formatName ?? formatName(c.formatId)}</TableCell>
                      <TableCell>{c.facilityCode ?? "—"}</TableCell>
                      <TableCell>{c.cardNumber ?? "—"}</TableCell>
                      <TableCell>{fmtDate(c.activationDateUtc)}</TableCell>
                      <TableCell>{fmtDate(c.expirationDateUtc)}</TableCell>
                      <TableCell>{c.status ?? "—"}</TableCell>
                      <TableCell>
                        {c.credentialId ? (
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-destructive hover:text-destructive"
                                disabled={remove.isPending}
                                aria-label={t("credentials.deleteAria")}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>{t("credentials.deleteConfirmTitle")}</AlertDialogTitle>
                                <AlertDialogDescription>
                                  {t("credentials.deleteConfirmDescription", {
                                    name: c.name ?? c.cardNumber ?? "",
                                  })}
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() => remove.mutate(c.credentialId!)}
                                >
                                  {t("common.delete")}
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}