import { useState } from "react";
import { cn } from "@/lib/utils";
import { DatePickerField } from "@/components/DatePickerField";
import { TimeField } from "@/components/TimeField";

/**
 * Campo de data e hora no lugar de <input type="datetime-local"> (que segue o idioma do
 * navegador, não o do app). O valor tem o mesmo formato do campo nativo:
 * yyyy-MM-ddTHH:mm na hora local, ou "" sem data. Em coluna estreita a hora desce para
 * a linha de baixo em vez de espremer a data.
 */
export function DateTimeField({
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
  const date = /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
  // Hora escolhida antes da data: fica guardada até a data ser informada.
  const [pendingTime, setPendingTime] = useState("00:00");
  const time = date && /^\d{2}:\d{2}/.test(value.slice(11)) ? value.slice(11, 16) : pendingTime;

  return (
    <div className={cn("flex flex-wrap items-start gap-2", className)}>
      <DatePickerField
        id={id}
        value={date}
        onChange={(d) => onChange(d ? `${d}T${time}` : "")}
        disabled={disabled}
        trackExpiration={false}
        clearable={false}
        className="min-w-[9.5rem] flex-1"
      />
      <TimeField
        value={time}
        onChange={(t) => {
          setPendingTime(t);
          if (date) onChange(`${date}T${t}`);
        }}
        disabled={disabled}
      />
    </div>
  );
}
