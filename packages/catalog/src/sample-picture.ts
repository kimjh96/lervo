/** A small picture for the image demos, drawn inline so the catalog needs no asset. */
export function samplePicture(hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="hsl(${hue} 45% 32%)"/><rect x="24" y="24" width="180" height="14" rx="4" fill="hsl(${hue} 30% 70%)"/><rect x="24" y="52" width="250" height="10" rx="4" fill="hsl(${hue} 25% 55%)"/><rect x="24" y="72" width="210" height="10" rx="4" fill="hsl(${hue} 25% 55%)"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
