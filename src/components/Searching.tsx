import { Hourglass, Search } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Lupa do botão de pesquisa; vira ampulheta enquanto a consulta está em andamento. */
export function SearchIcon({ busy, className }: { busy: boolean; className?: string }) {
  return busy ? (
    <Hourglass className={cn("h-4 w-4 animate-pulse", className)} />
  ) : (
    <Search className={cn("h-4 w-4", className)} />
  );
}

/** Ampulheta exibida no lugar do resultado enquanto a pesquisa não termina. */
export function Searching({ label, className }: { label?: string; className?: string }) {
  const { t } = useT();
  return (
    <div
      role="status"
      className={cn(
        "flex cursor-wait items-center justify-center gap-2 py-6 text-sm text-muted-foreground",
        className,
      )}
    >
      <Hourglass className="h-5 w-5 animate-pulse" />
      {label ?? t("common.loading")}
    </div>
  );
}
