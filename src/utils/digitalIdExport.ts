import type {DigitalIdCardData} from '../../shared/experienceTypes';

function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) {
      resolve(null);
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'DR';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatDateShort(iso: string | null): string {
  if (!iso) return 'Not available';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Not available';
  return new Date(ms).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
  });
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 2 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

export async function renderDigitalIdCanvas(
  card: DigitalIdCardData,
  qrDataUrl: string,
): Promise<HTMLCanvasElement> {
  const width = 1280;
  const height = 780;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to initialize canvas export.');
  }

  // Deep matte obsidian background
  ctx.fillStyle = '#090204';
  ctx.fillRect(0, 0, width, height);

  // Subtle ambient red neon radial glows
  const topGlow = ctx.createRadialGradient(260, 120, 10, 260, 120, 520);
  topGlow.addColorStop(0, 'rgba(220, 38, 38, 0.28)');
  topGlow.addColorStop(0.55, 'rgba(127, 29, 29, 0.1)');
  topGlow.addColorStop(1, 'rgba(9, 2, 4, 0)');
  ctx.fillStyle = topGlow;
  ctx.fillRect(0, 0, width, height);

  const botGlow = ctx.createRadialGradient(1040, 660, 20, 1040, 660, 440);
  botGlow.addColorStop(0, 'rgba(239, 68, 68, 0.22)');
  botGlow.addColorStop(1, 'rgba(9, 2, 4, 0)');
  ctx.fillStyle = botGlow;
  ctx.fillRect(0, 0, width, height);

  // Main card container
  const pad = 44;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;
  drawRoundedRect(ctx, pad, pad, cardW, cardH, 38);
  const cardBg = ctx.createLinearGradient(pad, pad, pad + cardW, pad + cardH);
  cardBg.addColorStop(0, '#1f060c');
  cardBg.addColorStop(0.52, '#110306');
  cardBg.addColorStop(1, '#1c050a');
  ctx.fillStyle = cardBg;
  ctx.fill();

  // Animated-style neon crimson perimeter stroke
  const borderGrad = ctx.createLinearGradient(pad, pad, pad + cardW, pad + cardH);
  borderGrad.addColorStop(0, 'rgba(252, 165, 165, 0.9)');
  borderGrad.addColorStop(0.32, 'rgba(239, 68, 68, 0.85)');
  borderGrad.addColorStop(0.68, 'rgba(153, 27, 27, 0.5)');
  borderGrad.addColorStop(1, 'rgba(248, 113, 113, 0.9)');
  ctx.lineWidth = 3;
  ctx.strokeStyle = borderGrad;
  ctx.stroke();

  // Subtle decorative diagonal grid lines inside card
  ctx.save();
  drawRoundedRect(ctx, pad + 2, pad + 2, cardW - 4, cardH - 4, 36);
  ctx.clip();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.lineWidth = 1;
  for (let x = pad; x < pad + cardW; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, pad);
    ctx.lineTo(x, pad + cardH);
    ctx.stroke();
  }
  for (let y = pad; y < pad + cardH; y += 48) {
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(pad + cardW, y);
    ctx.stroke();
  }
  ctx.restore();

  // Header hairline
  ctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
  ctx.fillRect(pad + 52, pad + 126, cardW - 104, 1.5);

  const [logoImg, avatarImg, qrImg] = await Promise.all([
    loadImageSafe('/assets/aistudio/IMG_20261205_160310_099_906302a1.jpg'),
    card.avatar ? loadImageSafe(card.avatar) : Promise.resolve(null),
    loadImageSafe(qrDataUrl),
  ]);

  // Brand logo
  const logoX = pad + 52;
  const logoY = pad + 38;
  drawRoundedRect(ctx, logoX, logoY, 64, 64, 16);
  ctx.fillStyle = '#070305';
  ctx.fill();
  if (logoImg) {
    ctx.save();
    drawRoundedRect(ctx, logoX + 2, logoY + 2, 60, 60, 14);
    ctx.clip();
    ctx.drawImage(logoImg, logoX + 2, logoY + 2, 60, 60);
    ctx.restore();
  }
  drawRoundedRect(ctx, logoX, logoY, 64, 64, 16);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.7)';
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 34px "Barlow Condensed", sans-serif';
  ctx.fillText('RA DRACO X AI PRO', logoX + 82, logoY + 34);
  ctx.fillStyle = '#fca5a5';
  ctx.font = '600 15px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('OFFICIAL VERIFIED DIGITAL IDENTITY', logoX + 82, logoY + 58);

  // Status badge (top right)
  const statusColor =
    card.status === 'ACTIVE'
      ? {bg: 'rgba(16, 185, 129, 0.16)', border: 'rgba(52, 211, 153, 0.7)', text: '#6ee7b7'}
      : card.status === 'EXPIRED'
        ? {bg: 'rgba(245, 158, 11, 0.16)', border: 'rgba(251, 191, 36, 0.7)', text: '#fcd34d'}
        : {bg: 'rgba(239, 68, 68, 0.18)', border: 'rgba(248, 113, 113, 0.75)', text: '#fca5a5'};
  const badgeText = card.status;
  ctx.font = '700 16px "JetBrains Mono", monospace';
  const badgeW = Math.max(132, ctx.measureText(badgeText).width + 48);
  const badgeX = pad + cardW - 52 - badgeW;
  const badgeY = pad + 50;
  drawRoundedRect(ctx, badgeX, badgeY, badgeW, 42, 21);
  ctx.fillStyle = statusColor.bg;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = statusColor.border;
  ctx.stroke();
  ctx.fillStyle = statusColor.text;
  ctx.fillText(badgeText, badgeX + (badgeW - ctx.measureText(badgeText).width) / 2, badgeY + 27);

  // Avatar circle
  const avX = pad + 52;
  const avY = pad + 168;
  const avSize = 148;
  ctx.save();
  ctx.beginPath();
  ctx.arc(avX + avSize / 2, avY + avSize / 2, avSize / 2, 0, Math.PI * 2);
  ctx.fillStyle = '#24070e';
  ctx.fill();
  ctx.clip();
  if (avatarImg) {
    ctx.drawImage(avatarImg, avX, avY, avSize, avSize);
  } else {
    ctx.fillStyle = '#fecaca';
    ctx.font = '800 52px "Barlow Condensed", sans-serif';
    const initials = getInitials(card.displayName);
    const tw = ctx.measureText(initials).width;
    ctx.fillText(initials, avX + (avSize - tw) / 2, avY + avSize / 2 + 18);
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(avX + avSize / 2, avY + avSize / 2, avSize / 2 + 2, 0, Math.PI * 2);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
  ctx.stroke();

  // Member name, membership level, email
  const infoX = avX + avSize + 38;
  const maxInfoW = 540;
  ctx.fillStyle = '#a1a1aa';
  ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('MEMBER NAME', infoX, avY + 26);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 44px "Barlow Condensed", sans-serif';
  ctx.fillText(truncateText(ctx, card.displayName.toUpperCase(), maxInfoW), infoX, avY + 72);

  ctx.fillStyle = '#f87171';
  ctx.font = '700 18px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(truncateText(ctx, card.membershipLevel, maxInfoW), infoX, avY + 106);

  ctx.fillStyle = '#d4d4d8';
  ctx.font = '500 17px "JetBrains Mono", monospace';
  ctx.fillText(truncateText(ctx, card.email || 'Terminal Key Account', maxInfoW), infoX, avY + 138);

  // Bottom-left metadata grid
  const metaY = pad + 378;
  const cells = [
    {label: 'UNIQUE MEMBER ID', value: card.memberId, accent: true},
    {label: 'MEMBERSHIP TIER', value: card.membershipLevel, accent: false},
    {label: 'REGISTERED', value: formatDateShort(card.registeredAt), accent: false},
    {label: 'ACCESS VALIDITY', value: card.expiresAt ? formatDateShort(card.expiresAt) : 'Active Term', accent: false},
  ];
  const cellW = 352;
  const cellH = 104;
  cells.forEach((cell, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const cx = pad + 52 + col * (cellW + 22);
    const cy = metaY + row * (cellH + 20);
    drawRoundedRect(ctx, cx, cy, cellW, cellH, 20);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = cell.accent ? 'rgba(239, 68, 68, 0.55)' : 'rgba(255, 255, 255, 0.1)';
    ctx.stroke();

    ctx.fillStyle = '#a1a1aa';
    ctx.font = '600 13px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(cell.label, cx + 22, cy + 36);

    ctx.fillStyle = cell.accent ? '#fecaca' : '#f4f4f5';
    ctx.font = cell.accent ? '700 26px "JetBrains Mono", monospace' : '700 22px "Plus Jakarta Sans", sans-serif';
    ctx.fillText(truncateText(ctx, cell.value, cellW - 44), cx + 22, cy + 76);
  });

  // Right QR Panel
  const qrPanelW = 310;
  const qrPanelH = 420;
  const qrPanelX = pad + cardW - 52 - qrPanelW;
  const qrPanelY = pad + 178;
  drawRoundedRect(ctx, qrPanelX, qrPanelY, qrPanelW, qrPanelH, 26);
  ctx.fillStyle = 'rgba(10, 2, 5, 0.78)';
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.48)';
  ctx.stroke();

  const qrBoxSize = 236;
  const qrBoxX = qrPanelX + (qrPanelW - qrBoxSize) / 2;
  const qrBoxY = qrPanelY + 34;
  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 18);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  if (qrImg) {
    ctx.drawImage(qrImg, qrBoxX + 12, qrBoxY + 12, qrBoxSize - 24, qrBoxSize - 24);
  }

  ctx.fillStyle = '#fecaca';
  ctx.font = '700 15px "Plus Jakarta Sans", sans-serif';
  const scanLabel = 'SCAN TO VERIFY MEMBER';
  ctx.fillText(scanLabel, qrPanelX + (qrPanelW - ctx.measureText(scanLabel).width) / 2, qrBoxY + qrBoxSize + 44);

  ctx.fillStyle = '#a1a1aa';
  ctx.font = '500 13px "JetBrains Mono", monospace';
  const sub1 = 'TOKENIZED PUBLIC CHECK';
  ctx.fillText(sub1, qrPanelX + (qrPanelW - ctx.measureText(sub1).width) / 2, qrBoxY + qrBoxSize + 74);
  const sub2 = 'NO PRIVATE DATA EXPOSED';
  ctx.fillText(sub2, qrPanelX + (qrPanelW - ctx.measureText(sub2).width) / 2, qrBoxY + qrBoxSize + 98);

  // Footer note
  ctx.fillStyle = '#71717a';
  ctx.font = '500 13px "JetBrains Mono", monospace';
  ctx.fillText(
    `ISSUED ${formatDateShort(card.issuedAt).toUpperCase()}  •  RA DRACO X AI PRO SECURE REGISTRY`,
    pad + 52,
    pad + cardH - 28,
  );

  return canvas;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_500);
}

export async function downloadDigitalIdPng(card: DigitalIdCardData, qrDataUrl: string): Promise<void> {
  const canvas = await renderDigitalIdCanvas(card, qrDataUrl);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Failed to encode PNG.'))), 'image/png');
  });
  triggerBlobDownload(blob, `${card.memberId.toLowerCase()}-digital-id.png`);
}

function buildSingleImagePdf(jpegBytes: Uint8Array, imgWidth: number, imgHeight: number): Blob {
  // Landscape card PDF sized cleanly in points (640 x 390 pt)
  const pageW = 640;
  const pageH = Math.round((imgHeight / imgWidth) * pageW);
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let byteLength = 0;

  const pushStr = (s: string) => {
    const bytes = encoder.encode(s);
    chunks.push(bytes);
    byteLength += bytes.length;
  };
  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    byteLength += b.length;
  };

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  offsets.push(byteLength);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets.push(byteLength);
  pushStr('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

  offsets.push(byteLength);
  pushStr(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
  );

  offsets.push(byteLength);
  pushStr(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgWidth} /Height ${imgHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`,
  );
  pushBytes(jpegBytes);
  pushStr('\nendstream\nendobj\n');

  const contentStream = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;
  offsets.push(byteLength);
  pushStr(`5 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}endstream\nendobj\n`);

  const xrefStart = byteLength;
  pushStr(`xref\n0 ${offsets.length}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`,
  );

  const normalized = chunks.map((chunk) => chunk.slice().buffer as ArrayBuffer);
  return new Blob(normalized, {type: 'application/pdf'});
}

export async function downloadDigitalIdPdf(card: DigitalIdCardData, qrDataUrl: string): Promise<void> {
  const canvas = await renderDigitalIdCanvas(card, qrDataUrl);
  const jpegBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Failed to encode PDF image.'))), 'image/jpeg', 0.94);
  });
  const jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
  const pdfBlob = buildSingleImagePdf(jpegBytes, canvas.width, canvas.height);
  triggerBlobDownload(pdfBlob, `${card.memberId.toLowerCase()}-digital-id.pdf`);
}
