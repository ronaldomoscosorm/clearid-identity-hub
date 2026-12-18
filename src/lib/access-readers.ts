// Leitoras (porta + lado) dos eventos de acesso: a que site cada uma pertence.

/** Só letras e números, em minúsculas, para "ALP-1" e "ALP1" casarem. */
const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Código no fim do nome do site: "LA-BR-Alphaville (ALP-1)" → "alp1". */
export const siteCode = (name: string) => {
  const m = name.match(/\(([^)]+)\)\s*$/);
  return m ? alnum(m[1]) : "";
};

/** Código no início do nome da porta: "ALP1-PT Vidro", "FMA1 - Cancela" → "alp1", "fma1". */
export const doorCode = (door: string) => {
  const m = door.match(/^\s*([A-Za-z]{2,}-?\d+)\b/);
  return m ? alnum(m[1]) : "";
};

/** Site de cada código, para achar o site da porta que não tem site gravado. */
export function sitesByCode(sites: { name: string }[]): Map<string, string> {
  const byCode = new Map<string, string>();
  for (const st of sites) {
    const code = siteCode(st.name);
    if (code && !byCode.has(code)) byCode.set(code, st.name);
  }
  return byCode;
}
