export const DELIVERY_PROOF_BUCKET = 'delivery-proofs';
export const DELIVERY_PROOF_MAX_BYTES = 2 * 1024 * 1024;

export interface DeliveryProof {
  id: string;
  branch_id: string;
  order_reference: string;
  manifest_id: string | null;
  received_by: string;
  received_at: string;
  notes: string | null;
  photo_path: string | null;
  signature_path: string | null;
  recorded_by_name: string | null;
  created_at: string;
}

/** Same rule as record_delivery_proof(): folder-safe order reference. */
export function deliveryProofFolder(branchId: string, reference: string): string {
  return `${branchId}/${reference.trim().replace(/[^A-Za-z0-9._-]/g, '_')}/`;
}

export function deliveryProofPath(branchId: string, reference: string, kind: 'photo' | 'signature', id: string, ext: 'jpg' | 'png') {
  return `${deliveryProofFolder(branchId, reference)}${kind}-${id}.${ext}`;
}

/** "YYYY-MM-DDTHH:mm" in local time for <input type="datetime-local">. */
export function toLocalInputValue(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

/** Downscale and re-encode a camera photo to JPEG so it stays well under the 2 MB bucket limit. */
export async function compressPhoto(file: File, maxSide = 1600): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('File harus berupa gambar.');
  const bitmap = await createImageBitmap(file);
  try {
    let quality = 0.75;
    let side = maxSide;
    for (let attempt = 0; attempt < 4; attempt++) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Browser tidak mendukung pengolahan foto.');
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= DELIVERY_PROOF_MAX_BYTES * 0.9) return blob;
      quality -= 0.15;
      side = Math.round(side * 0.75);
    }
  } finally {
    bitmap.close?.();
  }
  throw new Error('Foto terlalu besar. Coba ambil ulang dengan resolusi lebih kecil.');
}
