import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PDFDocument, PDFFont, PDFPage, RGB } from "pdf-lib";

export interface PdfFonts {
  latin: PDFFont;
  latinBold: PDFFont;
  latinExtended: PDFFont;
  latinExtendedBold: PDFFont;
  greek: PDFFont;
  greekBold: PDFFont;
  greekExtended: PDFFont;
  greekExtendedBold: PDFFont;
}

function resolveFontFile(filename: string): string {
  const relative = path.join("@fontsource", "noto-sans", "files", filename);
  const resourcesPath = (process as typeof process & { resourcesPath?: string }).resourcesPath;
  const starts = [process.cwd(), path.dirname(fileURLToPath(import.meta.url))];
  if (resourcesPath) starts.unshift(path.join(resourcesPath, "app.asar"));
  const visited = new Set<string>();
  for (const start of starts) {
    let directory = path.resolve(start);
    while (!visited.has(directory)) {
      visited.add(directory);
      const candidate = path.join(directory, "node_modules", relative);
      if (existsSync(candidate)) return candidate;
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  throw new Error(`Could not resolve export font: ${filename}`);
}

function fontForCharacter(value: string, fonts: PdfFonts, bold: boolean): PDFFont {
  if (/[\u1f00-\u1fff]/u.test(value)) return bold ? fonts.greekExtendedBold : fonts.greekExtended;
  if (/[\u0370-\u03ff]/u.test(value)) return bold ? fonts.greekBold : fonts.greek;
  if (/[\u0100-\u024f]/u.test(value)) return bold ? fonts.latinExtendedBold : fonts.latinExtended;
  return bold ? fonts.latinBold : fonts.latin;
}

export function richTextWidth(value: string, fonts: PdfFonts, size: number, bold: boolean): number {
  return [...value].reduce((width, character) => width + fontForCharacter(character, fonts, bold).widthOfTextAtSize(character, size), 0);
}

export function wrapRichText(value: string, fonts: PdfFonts, size: number, width: number, bold = false): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\r?\n/u)) {
    const tokens = paragraph.split(/(\s+)/u).filter(Boolean);
    let current = "";
    for (const token of tokens) {
      const candidate = `${current}${token}`;
      if (richTextWidth(candidate, fonts, size, bold) <= width) {
        current = candidate;
        continue;
      }
      if (current.trim()) lines.push(current.trimEnd());
      current = token.trimStart();
      while (current && richTextWidth(current, fonts, size, bold) > width) {
        let cut = 1;
        while (cut < [...current].length && richTextWidth([...current].slice(0, cut + 1).join(""), fonts, size, bold) <= width) cut += 1;
        const characters = [...current];
        lines.push(characters.slice(0, cut).join(""));
        current = characters.slice(cut).join("");
      }
    }
    lines.push(current.trimEnd());
  }
  return lines.length ? lines : [""];
}

export function drawRichLine(page: PDFPage, value: string, x: number, y: number, size: number, color: RGB, fonts: PdfFonts, bold = false): void {
  let cursor = x;
  let activeFont: PDFFont | null = null;
  let run = "";
  const flush = () => {
    if (!run || !activeFont) return;
    page.drawText(run, { x: cursor, y, size, font: activeFont, color });
    cursor += activeFont.widthOfTextAtSize(run, size);
    run = "";
  };
  for (const character of value || " ") {
    const nextFont = fontForCharacter(character, fonts, bold);
    if (activeFont && nextFont !== activeFont) flush();
    activeFont = nextFont;
    run += character;
  }
  flush();
}

export async function loadPdfFonts(pdf: PDFDocument): Promise<PdfFonts> {
  const load = async (filename: string) => pdf.embedFont(await readFile(resolveFontFile(filename)), { subset: true });
  return {
    latin: await load("noto-sans-latin-400-normal.woff"),
    latinBold: await load("noto-sans-latin-600-normal.woff"),
    latinExtended: await load("noto-sans-latin-ext-400-normal.woff"),
    latinExtendedBold: await load("noto-sans-latin-ext-600-normal.woff"),
    greek: await load("noto-sans-greek-400-normal.woff"),
    greekBold: await load("noto-sans-greek-600-normal.woff"),
    greekExtended: await load("noto-sans-greek-ext-400-normal.woff"),
    greekExtendedBold: await load("noto-sans-greek-ext-600-normal.woff"),
  };
}
