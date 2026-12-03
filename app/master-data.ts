import { buildProductName, canonicalProductName, hasClassification, productHeatTreatmentLabel, treatmentOf } from "./classification";
import type { Client, Product } from "./data";

export type ClientProductAsset = {
  id: number | string;
  clientProductId: number | string;
  storagePath: string;
  fileName: string;
  assetType: "photo" | "plan";
  mimeType: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  sizeBytes: number;
  altText: string;
  isPrimary: boolean;
  active: boolean;
  createdAt: string;
};

export type ClientProduct = {
  id: number | string;
  clientId: string;
  productId: string;
  code: string;
  operationalName?: string;
  active: boolean;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
  product: Product;
  assets: ClientProductAsset[];
};

export type ClientMaster = Client & {
  active: boolean;
  updatedAt: string;
};

/** Planta adicional de un cliente. La dirección de la ficha es la planta principal. */
export type ClientSite = {
  id: number | string;
  clientId: string;
  name: string;
  address: string;
  department?: string;
  active: boolean;
};

export type ClientDetail = {
  client: ClientMaster;
  products: ClientProduct[];
  sites?: ClientSite[];
};

export type ClientProductOption = {
  id: number | string;
  productId: string;
  kind?: Product["kind"];
  label: string;
  code: string;
  clientAddress?: string;
  treatmentRequired: boolean;
};

export const allowedAssetTypes = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export const maximumAssetBytes = 6 * 1024 * 1024;

export function clientProductReady(item: Pick<ClientProduct, "code" | "assets"> & { product?: Pick<Product, "code"> }) {
  return Boolean((item.product?.code ?? item.code).trim());
}

export function productLabel(product: Product, operationalName?: string) {
  if (!operationalName?.trim() && hasClassification(product)) return canonicalProductName(product.stockName?.trim() || buildProductName(product));
  const name = operationalName?.trim();
  if (name) return canonicalProductName(name);
  const base = product.stockName?.trim() || [product.kind, product.measure ?? "Sin medida"].join(" / ");
  const treatment = productHeatTreatmentLabel(base) ? "" : treatmentOf(product);
  return canonicalProductName([base, treatment].filter(Boolean).join(" / "));
}
