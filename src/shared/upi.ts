import { formatMinorAsDecimalString } from './finance.ts';
import type { TripMember } from './types.ts';

export function getMemberUpiId(member: Pick<TripMember, 'upiId' | 'contactNote'>): string {
  const direct = (member.upiId || '').trim();
  if (direct) return direct;
  const match = (member.contactNote || '').match(/UPI:\s*([a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+)/i);
  return match ? match[1] : '';
}

export function buildUpiPayUri(params: {
  upiId: string;
  payeeName: string;
  currency?: string;
  amountMinor?: number;
  note?: string;
}): string {
  const currency = (params.currency || 'INR').toUpperCase();
  const query = new URLSearchParams();
  query.set('pa', params.upiId.trim());
  query.set('pn', params.payeeName.trim() || 'Trip Member');
  query.set('cu', currency);
  if (typeof params.amountMinor === 'number' && params.amountMinor > 0) {
    query.set('am', formatMinorAsDecimalString(params.amountMinor, currency));
  }
  if (params.note && params.note.trim()) {
    query.set('tn', params.note.trim().slice(0, 60));
  }
  return `upi://pay?${query.toString().replace(/\+/g, '%20')}`;
}

export async function readAndCompressQrImageFile(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a PNG, JPEG, or WebP QR image file.');
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new Error('QR image file must be under 5 MB.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read the selected image.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Invalid image file.'));
    el.src = rawDataUrl;
  });

  const maxSide = 440;
  const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image processing is unavailable in this browser.');
  }

  ctx.fillStyle = '#fbf8f2';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  const pngDataUrl = canvas.toDataURL('image/png');
  if (pngDataUrl.length <= 420000) {
    return pngDataUrl;
  }

  const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.85);
  if (jpegDataUrl.length > 420000) {
    throw new Error('QR image is too complex to store. Please crop closer to the QR square.');
  }
  return jpegDataUrl;
}
