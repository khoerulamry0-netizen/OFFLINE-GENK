/**
 * First filled brand that is not just the SKU code. Item names here start with the SKU code, so the
 * brand is never guessed from the name; '' means it still has to be filled in.
 */
export function pickBrand(skuId: string | undefined, ...candidates: Array<string | undefined>): string {
  const sku = (skuId || '').trim().toUpperCase();
  for (const candidate of candidates) {
    const brand = (candidate || '').trim();
    if (brand && brand !== '-' && brand.toUpperCase() !== sku) return brand;
  }
  return '';
}
