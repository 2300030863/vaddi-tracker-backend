import { createRequire } from 'node:module';
import writeExcelFile from 'write-excel-file/node';
import PDFDocument from 'pdfkit';
import { formatINR } from '../shared.js';

const require = createRequire(import.meta.url);
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'); // has the ₹ glyph
const BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

// Spreadsheet apps execute cells that start with these characters.
const safe = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

function toCsv(report) {
  const cell = (v) => `"${String(safe(v)).replaceAll('"', '""')}"`;
  const lines = [[report.title], [report.subtitle]];
  for (const s of report.sections) {
    lines.push([], [s.heading], s.columns.map((c) => c.label));
    for (const r of s.rows) lines.push(s.columns.map((c) => (c.money ? Number(r[c.key] || 0).toFixed(2) : r[c.key])));
    lines.push(s.columns.map((c, i) => (c.money ? s.totals[c.key].toFixed(2) : i === 0 ? 'Total' : '')));
  }
  return '﻿' + lines.map((l) => l.map(cell).join(',')).join('\r\n');
}

function toWorkbook(report) {
  const bold = (value) => ({ value, fontWeight: 'bold' });
  const amount = (value) => ({ value: Number(value) || 0, type: Number, format: '#,##0.00' });
  const text = (value) => (value === '' || value == null ? null : { value: String(safe(value)), type: String });
  return writeExcelFile(report.sections.map((s) => ({
    sheet: s.heading.slice(0, 31),
    columns: s.columns.map((c) => ({ width: c.key === 'rateText' ? 52 : c.money ? 18 : 16 })),
    data: [
      [bold(report.title)],
      [{ value: report.subtitle }],
      [],
      s.columns.map((c) => bold(c.money ? `${c.label} (₹)` : c.label)),
      ...s.rows.map((r) => s.columns.map((c) => (c.money ? amount(r[c.key]) : text(r[c.key])))),
      s.columns.map((c, i) => (c.money ? { ...amount(s.totals[c.key]), fontWeight: 'bold' } : i === 0 ? bold('Total') : null)),
    ],
  }))).toBuffer();
}

function writePdf(res, report) {
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 30 });
  doc.pipe(res);
  const width = doc.page.width - 60;
  const bottom = () => doc.page.height - 40;
  doc.font(BOLD).fontSize(15).fillColor('#0b2a4a').text(`VaddiTrack — ${report.title}`);
  doc.font(FONT).fontSize(9).fillColor('#555').text(report.subtitle);
  if (report.person) doc.text([report.person.name, report.person.mobile, report.person.address].filter(Boolean).join(' · '));

  for (const s of report.sections) {
    const weights = s.columns.map((c) => (c.key === 'rateText' ? 2.4 : c.money ? 1.25 : c.key === 'code' ? 0.8 : 1));
    const unit = width / weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => w * unit);
    const row = (values, bold = false) => {
      doc.font(bold ? BOLD : FONT).fontSize(7.5).fillColor('#111');
      const height = Math.max(...values.map((v, i) => doc.heightOfString(String(v), { width: widths[i] - 6 }))) + 6;
      if (doc.y + height > bottom()) {
        doc.addPage();
        if (!bold) row(s.columns.map((c) => c.label), true);
        doc.font(bold ? BOLD : FONT);
      }
      const y = doc.y;
      let x = 30;
      values.forEach((v, i) => {
        doc.text(String(v), x + 3, y + 3, { width: widths[i] - 6, align: s.columns[i].money ? 'right' : 'left' });
        x += widths[i];
      });
      doc.moveTo(30, y + height).lineTo(30 + width, y + height).strokeColor('#ddd').stroke();
      doc.x = 30;
      doc.y = y + height;
    };
    doc.moveDown();
    if (doc.y > bottom() - 60) doc.addPage();
    doc.font(BOLD).fontSize(10).fillColor('#0b2a4a').text(s.heading, 30);
    row(s.columns.map((c) => c.label), true);
    for (const r of s.rows) row(s.columns.map((c) => (c.money ? formatINR(r[c.key]) : r[c.key])));
    row(s.columns.map((c, i) => (c.money ? formatINR(s.totals[c.key]) : i === 0 ? 'Total' : '')), true);
  }
  doc.end();
}

const MIME = { csv: 'text/csv; charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };

export async function sendExport(res, format, report, name) {
  res.set({ 'Content-Type': MIME[format], 'Content-Disposition': `attachment; filename="${name}.${format}"` });
  if (format === 'csv') return res.send(toCsv(report));
  if (format === 'xlsx') return res.send(await toWorkbook(report));
  writePdf(res, report);
}
