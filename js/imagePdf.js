// JPG / PNG to PDF core. The JPEG bytes are embedded as they are (no quality loss);
// EXIF rotation (phone photos) is applied with a PDF transform.

export function exifOrientation(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    let p = 2;
    while (p + 4 <= v.byteLength && v.getUint8(p) === 0xff) {
      const marker = v.getUint8(p + 1);
      if (marker === 0xda) break;
      if (marker === 0xe1 && v.getUint32(p + 4) === 0x45786966) {
        const tiff = p + 10;
        const le = v.getUint16(tiff) === 0x4949;
        const ifd = tiff + v.getUint32(tiff + 4, le);
        for (let i = 0, n = v.getUint16(ifd, le); i < n; i++) {
          const e = ifd + 2 + i * 12;
          if (v.getUint16(e, le) === 0x0112) {
            const o = v.getUint16(e + 8, le);
            return o >= 1 && o <= 8 ? o : 1;
          }
        }
      }
      p += 2 + v.getUint16(p + 2);
    }
  } catch { /* damaged EXIF: treat as not rotated */ }
  return 1;
}

// Unit-square transforms for EXIF orientations 1-8.
const MATRIX = [
  [1, 0, 0, 1, 0, 0], [-1, 0, 0, 1, 1, 0], [-1, 0, 0, -1, 1, 1], [1, 0, 0, -1, 0, 1],
  [0, -1, -1, 0, 1, 1], [0, -1, 1, 0, 0, 1], [0, 1, 1, 0, 0, 0], [0, 1, -1, 0, 1, 0],
];

// One A4 page, portrait or landscape to match the picture, centred with a margin.
async function addImagePage(lib, pdf, bytes) {
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
  const img = isPng ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
  const o = exifOrientation(bytes);
  const [iw, ih] = o > 4 ? [img.height, img.width] : [img.width, img.height];
  const [pageW, pageH] = iw > ih ? [841.89, 595.28] : [595.28, 841.89];
  const scale = Math.min((pageW - 72) / iw, (pageH - 72) / ih);
  const w = iw * scale, h = ih * scale, x = (pageW - w) / 2, y = (pageH - h) / 2;
  const [a, b, c, d, e, f] = MATRIX[o - 1];
  const page = pdf.addPage([pageW, pageH]);
  page.node.setXObject(lib.PDFName.of("Photo"), img.ref);
  page.pushOperators(
    lib.pushGraphicsState(),
    lib.concatTransformationMatrix(a * w, b * h, c * w, d * h, e * w + x, f * h + y),
    lib.drawObject("Photo"),
    lib.popGraphicsState());
}

export async function buildImagePdf(lib, bytes) {
  return buildImagesPdf(lib, [{ bytes }]);
}

// One page per picture, in the order given. list: [{ bytes, name }]. Each JPG's data is stored unchanged.
export async function buildImagesPdf(lib, list) {
  const pdf = await lib.PDFDocument.create();
  for (const item of list) {
    try {
      await addImagePage(lib, pdf, item.bytes);
    } catch {
      throw new Error(`"${item.name || "An image"}" is not a valid JPG or PNG file.`);
    }
  }
  return pdf.save();
}
