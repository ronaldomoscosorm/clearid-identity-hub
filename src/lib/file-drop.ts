import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { useT } from "@/lib/i18n";

/** Confere o arquivo contra um atributo `accept` (extensões e tipos MIME). */
export function matchesAccept(file: File, accept?: string | null): boolean {
  const rules = (accept ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  if (rules.length === 0) return true;
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return rules.some((r) => {
    if (r.startsWith(".")) return name.endsWith(r);
    if (r.endsWith("/*")) return type.startsWith(r.slice(0, -1));
    return type === r;
  });
}

/** Mostra no `<input type="file">` os arquivos que chegaram por arrastar ou colar. */
export function setInputFiles(input: HTMLInputElement | null, files: File[]) {
  if (!input) return;
  try {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    input.files = dt.files;
  } catch {
    // Navegador sem DataTransfer(): a tela já mostra o nome do arquivo escolhido.
  }
}

type Zone = { el: HTMLElement; fallback: boolean; deliver: (files: File[]) => void };

const zones = new Set<Zone>();
let hovered: Zone | null = null;

function hasFiles(dt: DataTransfer | null): boolean {
  return !!dt && Array.from(dt.types).includes("Files");
}

/** Área que recebe o que foi colado: sob o ponteiro, em foco, a única da tela ou a padrão. */
function pasteTarget(): Zone | null {
  const live = [...zones].filter((z) => z.el.getClientRects().length > 0);
  if (hovered && live.includes(hovered)) return hovered;
  const active = document.activeElement;
  const focused = live.find((z) => active && z.el.contains(active));
  if (focused) return focused;
  if (live.length === 1) return live[0] ?? null;
  const fallbacks = live.filter((z) => z.fallback);
  return fallbacks.length === 1 ? (fallbacks[0] ?? null) : null;
}

function isTextField(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return target.type !== "file";
  return target instanceof HTMLElement && target.isContentEditable;
}

function onWindowPaste(e: ClipboardEvent) {
  const files = Array.from(e.clipboardData?.files ?? []);
  if (files.length === 0) return;
  // Células copiadas de planilha trazem texto e uma imagem: em campo de texto vale o texto.
  if (isTextField(e.target) && e.clipboardData?.types.includes("text/plain")) return;
  const zone = pasteTarget();
  if (!zone) return;
  e.preventDefault();
  zone.deliver(files);
}

/** Arquivo solto fora de uma área não pode fazer o navegador abrir o arquivo e sair da tela. */
function onWindowDrag(e: globalThis.DragEvent) {
  if (!hasFiles(e.dataTransfer)) return;
  const target = e.target instanceof Node ? e.target : null;
  if ([...zones].some((z) => z.el.contains(target))) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
}

function register(zone: Zone) {
  if (zones.size === 0) {
    window.addEventListener("paste", onWindowPaste);
    window.addEventListener("dragover", onWindowDrag);
    window.addEventListener("drop", onWindowDrag);
  }
  zones.add(zone);
}

function unregister(zone: Zone) {
  zones.delete(zone);
  if (hovered === zone) hovered = null;
  if (zones.size === 0) {
    window.removeEventListener("paste", onWindowPaste);
    window.removeEventListener("dragover", onWindowDrag);
    window.removeEventListener("drop", onWindowDrag);
  }
}

export type FileDropOptions = {
  onFiles: (files: File[]) => void;
  /** Mesmo formato do atributo `accept` do input; o que não bate é recusado. */
  accept?: string | null;
  multiple?: boolean;
  disabled?: boolean;
  /** Recebe o que for colado quando nenhuma área está sob o ponteiro nem em foco. */
  pasteFallback?: boolean;
};

/**
 * Faz de um elemento uma área que aceita arquivos arrastados ou colados (Ctrl+V),
 * entregando-os ao mesmo tratamento do seletor de arquivos da tela.
 */
export function useFileDrop(options: FileDropOptions) {
  const { t } = useT();
  const { disabled = false, pasteFallback = false } = options;
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const latest = useRef({ ...options, t });

  useEffect(() => {
    latest.current = { ...options, t };
  });

  const deliver = useCallback((files: File[]) => {
    const { accept, multiple, onFiles, t: tr } = latest.current;
    const accepted = files.filter((f) => matchesAccept(f, accept));
    if (accepted.length === 0) {
      toast.error(tr("fileDrop.invalidType"));
      return;
    }
    if (multiple && accepted.length < files.length) {
      toast.warning(tr("fileDrop.someIgnored", { n: files.length - accepted.length }));
    }
    onFiles(multiple ? accepted : accepted.slice(0, 1));
  }, []);

  useEffect(() => {
    if (!el || disabled) return;
    const zone: Zone = { el, fallback: pasteFallback, deliver };
    const enter = () => {
      hovered = zone;
    };
    const leave = () => {
      if (hovered === zone) hovered = null;
    };
    el.addEventListener("pointerenter", enter);
    el.addEventListener("pointerleave", leave);
    register(zone);
    return () => {
      el.removeEventListener("pointerenter", enter);
      el.removeEventListener("pointerleave", leave);
      unregister(zone);
      setDragging(false);
    };
  }, [el, disabled, pasteFallback, deliver]);

  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (disabled || !hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };

  const zoneProps = {
    ref: setEl,
    onDragEnter: onDragOver,
    onDragOver,
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      if (disabled || !hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      setDragging(false);
      deliver(Array.from(e.dataTransfer.files));
    },
  };

  return { zoneProps, dragging };
}

/** Realce da área enquanto um arquivo é arrastado sobre ela. */
export const DROP_ACTIVE_CLASS = "ring-2 ring-primary ring-offset-2 ring-offset-background";
