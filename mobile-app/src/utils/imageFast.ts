export interface PreparedUploadFile {
  blob: Blob;
  filename: string;
  mimeType: string;
  originalSize: number;
  finalSize: number;
  isImage: boolean;
  localPreviewUrl?: string;
  compressed: boolean;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

function replaceExt(name: string, nextExt: string): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  return `${stem}${nextExt}`;
}

function loadHtmlImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Fast client-side image optimizer:
 * - Resizes oversized phone photos/screenshots to max 1600px (crisp for code & UI inspection)
 * - Encodes to WebP (q=0.82) with JPEG fallback, shrinking 5MB screenshots to ~120-260KB in ~40ms
 * - Skips compression if `original: true`, animated GIF, or non-image file
 */
export async function prepareFileForUpload(
  file: File,
  options: { original?: boolean; maxDim?: number; quality?: number } = {},
): Promise<PreparedUploadFile> {
  const isImage =
    file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(file.name);
  const isGif = file.type === 'image/gif' || /\.gif$/i.test(file.name);
  const originalSize = file.size;

  if (!isImage || options.original || isGif || originalSize <= 140 * 1024) {
    return {
      blob: file,
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      originalSize,
      finalSize: originalSize,
      isImage,
      localPreviewUrl: isImage ? URL.createObjectURL(file) : undefined,
      compressed: false,
    };
  }

  const maxDim = options.maxDim ?? 1600;
  const quality = options.quality ?? 0.82;

  try {
    let srcW = 0;
    let srcH = 0;
    let drawSource: CanvasImageSource;
    let closeBitmap: (() => void) | null = null;

    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(file);
      srcW = bmp.width;
      srcH = bmp.height;
      drawSource = bmp;
      closeBitmap = () => bmp.close();
    } else {
      const img = await loadHtmlImage(file);
      srcW = img.naturalWidth || img.width;
      srcH = img.naturalHeight || img.height;
      drawSource = img;
    }

    try {
      const scale = Math.min(1, maxDim / Math.max(srcW, srcH, 1));
      const dstW = Math.max(1, Math.round(srcW * scale));
      const dstH = Math.max(1, Math.round(srcH * scale));

      const canvas = document.createElement('canvas');
      canvas.width = dstW;
      canvas.height = dstH;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(drawSource, 0, 0, dstW, dstH);

      let encoded = await canvasToBlob(canvas, 'image/webp', quality);
      let nextMime = 'image/webp';
      let nextExt = '.webp';

      // Some WebViews fall back to image/png when image/webp isn't supported
      if (!encoded || encoded.type !== 'image/webp') {
        encoded = await canvasToBlob(canvas, 'image/jpeg', Math.min(0.86, quality + 0.03));
        nextMime = 'image/jpeg';
        nextExt = '.jpg';
      }

      if (encoded && encoded.size > 0 && encoded.size < originalSize * 0.92) {
        return {
          blob: encoded,
          filename: replaceExt(file.name, nextExt),
          mimeType: nextMime,
          originalSize,
          finalSize: encoded.size,
          isImage: true,
          localPreviewUrl: URL.createObjectURL(encoded),
          compressed: true,
        };
      }
    } finally {
      closeBitmap?.();
    }
  } catch {
    // Fall back gracefully to original file
  }

  return {
    blob: file,
    filename: file.name,
    mimeType: file.type || 'application/octet-stream',
    originalSize,
    finalSize: originalSize,
    isImage: true,
    localPreviewUrl: URL.createObjectURL(file),
    compressed: false,
  };
}
