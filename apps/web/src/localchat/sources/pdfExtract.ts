export interface ExtractedPdfPage {
  readonly page: number;
  readonly text: string;
}

export interface PdfExtractProgress {
  readonly currentPage: number;
  readonly totalPages: number;
  readonly percent: number;
}

let workerConfigured = false;

async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist");
  if (!workerConfigured) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
    workerConfigured = true;
  }
  return pdfjs;
}

export function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function isTextItem(item: unknown): item is { readonly str: string; readonly hasEOL?: boolean } {
  return typeof item === "object" && item !== null && "str" in item && typeof item.str === "string";
}

/**
 * Extracts text page-by-page from a PDF File in the renderer using `pdfjs-dist`.
 * Empty pages are preserved with empty text so the server can detect scanned PDFs needing OCR.
 */
export async function extractPdfPages(
  file: File,
  onProgress?: (progress: PdfExtractProgress) => void,
): Promise<ReadonlyArray<ExtractedPdfPage>> {
  const pdfjs = await loadPdfJs();
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  const document = await loadingTask.promise;

  try {
    const totalPages = document.numPages;
    const pages: ExtractedPdfPage[] = [];

    for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        let line = "";
        const lines: string[] = [];

        for (const item of textContent.items) {
          if (!isTextItem(item)) continue;
          const part = item.str;
          if (part.length > 0) {
            line =
              line.length > 0 && !line.endsWith(" ") && !part.startsWith(" ")
                ? `${line} ${part}`
                : `${line}${part}`;
          }
          if (item.hasEOL) {
            lines.push(line.trimEnd());
            line = "";
          }
        }
        if (line.trim().length > 0) {
          lines.push(line.trimEnd());
        }

        pages.push({
          page: pageNumber,
          text: lines.join("\n").trim(),
        });
      } finally {
        page.cleanup();
      }

      onProgress?.({
        currentPage: pageNumber,
        totalPages,
        percent: totalPages > 0 ? Math.round((pageNumber / totalPages) * 100) : 100,
      });
    }

    return pages;
  } finally {
    await loadingTask.destroy();
  }
}
