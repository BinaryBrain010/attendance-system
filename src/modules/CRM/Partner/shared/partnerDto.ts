/**
 * Public product shape returned by the Partner API. Deliberately narrow: NO cost, NO internal ids,
 * NO company field, NO audit columns. price = current RETAIL price (null if not set yet). quantity is
 * only present when the product tracks stock. Images are the stored URLs (data URLs for imported art).
 */
export interface PartnerProductDTO {
  sku: string;
  name: string;
  brand: string | null;
  category: string | null;
  description: string | null;
  price: number | null;
  compareAtPrice: number | null;
  stockStatus: "in_stock" | "out_of_stock";
  quantity?: number | null;
  images: { url: string; isPrimary: boolean }[];
  updatedAt: string | null;
}

// A product row as fetched with { category, brand, prices, images } relations included.
export function toPartnerProduct(p: any, opts: { images: "full" | "thumb" } = { images: "full" }): PartnerProductDTO {
  const retail = (p.prices || []).find((pr: any) => pr.tier === "RETAIL" && !pr.pricePending && pr.price != null)
    || (p.prices || []).find((pr: any) => !pr.pricePending && pr.price != null);
  const images = (p.images || [])
    .slice()
    .sort((a: any, b: any) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0) || (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((im: any) => ({ url: opts.images === "thumb" ? (im.thumbUrl || im.url) : im.url, isPrimary: !!im.isPrimary }))
    .filter((im: any) => !!im.url);
  const dto: PartnerProductDTO = {
    sku: p.sku,
    name: p.name,
    brand: p.brand?.name ?? null,
    category: p.category?.name ?? null,
    description: p.description ?? null,
    price: retail?.price ?? null,
    compareAtPrice: null, // no list/compare price in the catalogue today
    stockStatus: p.stockStatus === "OUT_OF_STOCK" ? "out_of_stock" : "in_stock",
    images,
    updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : null,
  };
  if (p.trackStock) dto.quantity = p.stockQuantity ?? 0;
  return dto;
}

// Relation include used everywhere the partner DTO is built.
export const partnerProductInclude = {
  category: { select: { name: true } },
  brand: { select: { name: true } },
  prices: { where: { isDeleted: null, validTo: null } },
  images: { where: { isDeleted: null } },
} as const;
