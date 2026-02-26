import QRCode from "qrcode";

export async function generateQrDataUrl(qrText: string): Promise<string> {
  return QRCode.toDataURL(qrText, {
    errorCorrectionLevel: "M",
    margin: 2,
    scale: 6
  });
}
