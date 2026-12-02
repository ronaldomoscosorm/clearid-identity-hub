import { useEffect, useState } from "react";
import { dateLocale, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const pad = (n: number) => String(n).padStart(2, "0");

/** Aplica a máscara 00:00 a partir dos dígitos digitados. */
function maskTime(raw: string): string {
  const d = raw.replace(/\D/g, "").slice(0, 4);
  return d.length <= 2 ? d : `${d.slice(0, 2)}:${d.slice(2)}`;
}

/**
 * Campo de hora com máscara, no lugar de <input type="time"> (que segue o idioma do
 * navegador, não o do app): 24 horas em português e espanhol, 12 horas com AM/PM em
 * inglês. O valor é sempre HH:mm (24 horas); hora incompleta ou inválida não é emitida
 * e volta ao último valor ao sair do campo.
 */
export function TimeField({
  id,
  value,
  onChange,
  disabled = false,
  className,
}: {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const { lang } = useT();
  const hour12 = dateLocale(lang) === "en-US";
  const valid = /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  const hours = valid ? Number(value.slice(0, 2)) : 0;
  const minutes = valid ? value.slice(3, 5) : "00";
  const pm = hours >= 12;
  const shown = !valid ? "" : hour12 ? `${pad(((hours + 11) % 12) + 1)}:${minutes}` : value;

  // Texto digitado; segue o valor externo sempre que ele muda.
  const [text, setText] = useState(shown);
  useEffect(() => {
    setText(shown);
  }, [shown]);

  const toValue = (masked: string): string | null => {
    const m = /^(\d{2}):(\d{2})$/.exec(masked);
    if (!m) return null;
    const h = Number(m[1]);
    if (Number(m[2]) > 59) return null;
    if (!hour12) return h > 23 ? null : masked;
    if (h < 1 || h > 12) return null;
    return `${pad((h % 12) + (pm ? 12 : 0))}:${m[2]}`;
  };

  const commit = (masked: string) => {
    setText(masked);
    const v = toValue(masked);
    if (v && v !== value) onChange(v);
  };

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <Input
        id={id}
        value={text}
        onChange={(e) => commit(maskTime(e.target.value))}
        onBlur={() => {
          if (!toValue(text)) setText(shown);
        }}
        disabled={disabled}
        placeholder="hh:mm"
        inputMode="numeric"
        autoComplete="off"
        maxLength={5}
        className="w-[4.5rem] text-center tabular-nums"
      />
      {hour12 && (
        <Button
          type="button"
          variant="outline"
          disabled={disabled || !valid}
          className="h-9 w-11 shrink-0 px-0 text-xs"
          onClick={() => onChange(`${pad((hours + 12) % 24)}:${minutes}`)}
        >
          {pm ? "PM" : "AM"}
        </Button>
      )}
    </div>
  );
}
