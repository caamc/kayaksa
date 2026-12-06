// Certificate of completion for SpeakUpSafe Academy courses on Kayak Learn (A4 landscape), co-branded
// SpeakUpSafe Academy × Kayak Learn and signed by Anuj Matushankar Choudhary, Founder, SpeakUpSafe.
//
// The fixed artwork (frame, both logos, heading, signature, labels, footer) is one picture drawn from the Academy
// design at 250 dpi. Everything that differs per certificate is drawn over it as real text, in the design's own
// type: the holder's name and the course in Montserrat, the details in Inter, the course's badge as the seal and
// a QR code, drawn as vector squares, that opens this certificate's page at learn.kayaksa.com/verify.
import { PDFDocument, rgb } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import qrcode from "qrcode-generator";
import montserratBold from "../../brand/fonts-ttf/Montserrat-Bold.ttf";
import interSemi from "../../brand/fonts-ttf/Inter-SemiBold.ttf";
import interMedium from "../../brand/fonts-ttf/Inter-Medium.ttf";
import background from "../assets/academy/certificate-bg.jpg";
import badgeL101 from "../assets/academy/badge-SUS-L101.png";
import badgeL201 from "../assets/academy/badge-SUS-L201.png";
import badgeL301 from "../assets/academy/badge-SUS-L301.png";
import badgeL401 from "../assets/academy/badge-SUS-L401.png";
import badgeG101 from "../assets/academy/badge-KAYAK-G101.png";
import type { AcademyCertificateData } from "./routes";

const BADGES: Record<string, ArrayBuffer> = { "SUS-L101": badgeL101, "SUS-L201": badgeL201, "SUS-L301": badgeL301, "SUS-L401": badgeL401, "KAYAK-G101": badgeG101 };
const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const NAVY = hex("#082d6b"), BLUE = hex("#0155d6"), SLATE = hex("#475367");

// The design is laid out on a 1188 × 840 grid (4 units a millimetre). PDF points from its left and top.
const W = 841.89, H = 595.28, S = W / 1188;
const X = (u: number) => u * S;
const Y = (u: number) => H - u * S;

export const minutesText = (m: number) => (m < 60 ? `${m} minutes` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);

/** Splits a title into at most two lines that fit `max` points at `size`. */
export function wrapTitle(text: string, width: (s: string) => number, max: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (width(t) > max && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

export async function academyCertificatePdf(d: AcademyCertificateData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`Certificate of Completion — ${d.title}`);
  pdf.setAuthor("SpeakUpSafe Academy with Kayak Learn");
  pdf.setSubject(`Certificate ${d.id}`);
  pdf.setCreator("learn.kayaksa.com");
  pdf.setKeywords(["SpeakUpSafe Academy", "Kayak Learn", d.code, d.id]);
  const [mBold, iSemi, iMed] = await Promise.all([montserratBold, interSemi, interMedium].map((f) => pdf.embedFont(f as ArrayBuffer, { subset: true })));
  const p = pdf.addPage([W, H]);
  p.drawImage(await pdf.embedJpg(background as ArrayBuffer), { x: 0, y: 0, width: W, height: H });

  const centre = (text: string, font: any, size: number, yBase: number, color: any) =>
    p.drawText(text, { x: W / 2 - font.widthOfTextAtSize(text, size) / 2, y: yBase, size, font, color });

  // Holder: Montserrat 50, shrunk to fit the line under it.
  let ns = 50 * S;
  while (ns > 22 * S && mBold.widthOfTextAtSize(d.holder, ns) > X(860)) ns -= 1;
  centre(d.holder, mBold, ns, Y(372.9), NAVY);

  // Course: Montserrat 31 on up to two lines; smaller type if it still does not fit.
  let cs = 31 * S, lines = wrapTitle(d.title, (t) => mBold.widthOfTextAtSize(t, cs), X(948));
  while (lines.length > 2 && cs > 20 * S) { cs -= 1; lines = wrapTitle(d.title, (t) => mBold.widthOfTextAtSize(t, cs), X(948)); }
  lines.slice(0, 2).forEach((ln, i) => centre(ln, mBold, cs, Y(481.7 + i * 37.2 * (cs / (31 * S))), BLUE));

  const meta = [`Course ${d.code}`, minutesText(d.minutes), d.score != null ? `Final assessment ${d.score}%` : ""].filter(Boolean).join("  ·  ");
  centre(meta, iMed, 15 * S, Y(552.9), SLATE);

  const date = d.issued.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  p.drawText(date, { x: X(676), y: Y(661.5), size: 18 * S, font: iSemi, color: NAVY });
  let x = X(676);
  for (const ch of d.id) { p.drawText(ch, { x, y: Y(729.5), size: 18 * S, font: iSemi, color: NAVY }); x += iSemi.widthOfTextAtSize(ch, 18 * S) + 18 * S * 0.06; }

  // Seal: the course's own badge.
  const badge = BADGES[d.badge] || BADGES[d.code];
  if (badge) p.drawImage(await pdf.embedPng(badge), { x: X(96), y: Y(740), width: X(150), height: X(150) });

  // QR code, in vector squares, inside the frame drawn on the artwork.
  const q = qrcode(0, "M");
  q.addData(d.verifyUrl);
  q.make();
  const n = q.getModuleCount(), box = X(116), cell = box / n, ox = X(978), oy = Y(588 + 116);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!q.isDark(r, c)) continue;
      // Neighbouring dark squares in a row are drawn as one bar, so the code prints without hairline gaps.
      let run = 1;
      while (c + run < n && q.isDark(r, c + run)) run++;
      p.drawRectangle({ x: ox + c * cell, y: oy + (n - 1 - r) * cell, width: run * cell + 0.05, height: cell + 0.05, color: NAVY });
      c += run - 1;
    }
  }
  return pdf.save();
}
