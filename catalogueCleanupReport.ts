/**
 * Read-only catalogue-cleanup report for the Partner API go-live (Okasha Smart).
 * Lists the catalogue problems the Okasha team must fix before partners go live, as a CSV:
 *   - MISSING_PRICE : live OKASHASMART product with no usable price (no RETAIL row, or pricePending).
 *   - DUPLICATE_SKU : more than one live product sharing a (company, sku).
 *   - NO_SKU        : live product with a null/blank SKU.
 * Also folds in the source-sheet problems (duplicate SKUs, named rows with no SKU) when
 * data/OKASHA SMART ALL PRODUCTS.xlsx is present — those are the rows the import would drop.
 *
 * Read-only. Never writes.
 *   npx ts-node catalogueCleanupReport.ts                 (local DB)
 *   npx ts-node catalogueCleanupReport.ts --allow-remote  (prod DB)
 */
import fs from "fs";
import path from "path";
import ExcelJS from "exceljs";
import prisma from "./src/core/models/base.model";

const COMPANY = "OKASHASMART";
const DB = process.env.DATABASE_URL || "";
const host = (() => { try { return DB.split("://")[1].split("@").pop()!.split("/")[0].split(":")[0]; } catch { return ""; } })();
if (!["localhost", "127.0.0.1", "[::1]"].includes(host) && !process.argv.includes("--allow-remote")) {
  console.error(`[catalogueCleanupReport] REFUSING — DATABASE_URL host "${host}" is not local. Re-run with --allow-remote for prod.`); process.exit(2);
}

const csvCell = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const render = (v: any): string => {
  if (v == null) return ""; if (typeof v === "string") return v; if (typeof v === "number") return String(v);
  if (typeof v === "object") { if (Array.isArray(v.richText)) return v.richText.map((t: any) => t.text).join(""); if ("text" in v) return String(v.text); if ("result" in v) return String(v.result); }
  return "";
};

type Issue = { issue: string; source: string; sku: string; name: string; colour: string; category: string; detail: string };

async function main() {
  const out: Issue[] = [];

  // ---- DB side (authoritative: what partners would actually see) ----
  const products: any[] = await prisma.$queryRawUnsafe(`
    SELECT p.id, p.sku, p.name, p.status, c.name AS category,
           (p.specs->>'colour') AS colour,
           EXISTS (SELECT 1 FROM "ProductImage" i WHERE i."productId"=p.id AND i."isDeleted" IS NULL) AS has_image,
           (SELECT bool_or(price IS NOT NULL AND "pricePending"=false) FROM "PriceList" WHERE "productId"=p.id AND "isDeleted" IS NULL) AS has_price
    FROM "Product" p LEFT JOIN "Category" c ON c.id = p."categoryId"
    WHERE p.company='${COMPANY}' AND p."isDeleted" IS NULL
    ORDER BY c.name NULLS FIRST, p.sku
  `);
  const total = products.length;
  for (const p of products) {
    if (p.sku === null || String(p.sku).trim() === "") {
      out.push({ issue: "NO_SKU", source: "database", sku: "", name: p.name, colour: p.colour || "", category: p.category || "", detail: `product id ${p.id}` });
    }
    if (p.has_price !== true) {
      out.push({ issue: "MISSING_PRICE", source: "database", sku: p.sku || "", name: p.name, colour: p.colour || "", category: p.category || "", detail: "no usable RETAIL price (pricePending/placeholder)" });
    }
  }
  // DB duplicate (company, sku) among live
  const dbDupes: any[] = await prisma.$queryRawUnsafe(`
    SELECT sku, count(*) n FROM "Product" WHERE company='${COMPANY}' AND "isDeleted" IS NULL AND sku IS NOT NULL AND btrim(sku)<>''
    GROUP BY sku HAVING count(*)>1 ORDER BY n DESC
  `);
  for (const d of dbDupes) out.push({ issue: "DUPLICATE_SKU", source: "database", sku: d.sku, name: "", colour: "", category: "", detail: `${d.n} live rows share this SKU` });

  // ---- sheet side (structural problems the import would drop) ----
  const sheetArg = (process.argv.find((a) => a.startsWith("--sheet=")) || "").slice("--sheet=".length);
  const sheet = [sheetArg, path.join(__dirname, "data", "OKASHA SMART ALL PRODUCTS.xlsx"), path.join(__dirname, "data", "OKASHA_SMART_ALL_PRODUCTS.xlsx")].filter(Boolean).find((f) => { try { return fs.existsSync(f); } catch { return false; } });
  let sheetScanned = false;
  if (sheet) {
    sheetScanned = true;
    const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(sheet); const ws = wb.worksheets[0];
    const seen = new Map<string, number>(); let currentCategory = "";
    for (let r = 5; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const cRaw = row.getCell(3).value; const cText = typeof cRaw === "string" ? cRaw.trim() : "";
      const name = render(row.getCell(4).value).trim(); const colour = render(row.getCell(5).value).trim(); const sku = render(row.getCell(6).value).trim();
      if (cText && (sku === "" || norm(sku) === norm(cText))) { currentCategory = norm(cText); continue; }
      if (!name && !sku) continue;
      if (!sku) { out.push({ issue: "NO_SKU", source: "sheet", sku: "", name, colour, category: currentCategory, detail: `sheet row ${r} (named product, no SKU)` }); continue; }
      if (seen.has(sku)) { out.push({ issue: "DUPLICATE_SKU", source: "sheet", sku, name, colour, category: currentCategory, detail: `sheet row ${r} duplicates row ${seen.get(sku)}` }); continue; }
      seen.set(sku, r);
    }
  }

  // ---- write CSV ----
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outPath = path.join(__dirname, `catalogue-cleanup-${stamp}.csv`);
  const header = ["issue", "source", "sku", "name", "colour", "category", "detail"];
  const lines = [header.map(csvCell).join(",")];
  const order = { NO_SKU: 0, DUPLICATE_SKU: 1, MISSING_PRICE: 2 } as Record<string, number>;
  out.sort((a, b) => (order[a.issue] - order[b.issue]) || a.sku.localeCompare(b.sku));
  for (const i of out) lines.push([i.issue, i.source, i.sku, i.name, i.colour, i.category, i.detail].map(csvCell).join(","));
  fs.writeFileSync(outPath, lines.join("\r\n") + "\r\n");

  const counts: Record<string, number> = {};
  for (const i of out) counts[i.issue] = (counts[i.issue] || 0) + 1;
  console.log(`[catalogueCleanupReport] OKASHASMART live products: ${total}`);
  console.log(`[catalogueCleanupReport] sheet scanned: ${sheetScanned ? sheet : "NO (data/OKASHA SMART ALL PRODUCTS.xlsx not found — DUPLICATE_SKU/NO_SKU from sheet omitted)"}`);
  console.log(`[catalogueCleanupReport] issues: ${Object.entries(counts).map(([k, v]) => `${k}:${v}`).join(", ") || "none"}`);
  console.log(`[catalogueCleanupReport] CSV: ${outPath}`);
  await prisma.$disconnect();
}
main().catch(async (e) => { console.error("[catalogueCleanupReport] error", e); await prisma.$disconnect(); process.exit(1); });
