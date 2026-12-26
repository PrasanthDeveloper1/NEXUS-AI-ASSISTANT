'use strict';

/**
 * Office CodeAct & Live COM Engine (Stage 5)
 *
 * Implements CoAct-1 / Agent-S3 CodeAct-over-GUI for Microsoft Word, Excel, and PowerPoint:
 * 1. Headless `.xlsx` creation & inspection via `exceljs` in <100 ms (with formulas & styling).
 * 2. Live Windows Office COM automation (`Excel.Application`, `Word.Application`, `PowerPoint.Application`).
 * 3. Document-to-PDF conversion via Office COM `ExportAsFixedFormat` or LibreOffice fallback.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function safeOutFile(rawPath, defaultName, homedir = os.homedir()) {
  const home = path.resolve(homedir);
  const candidate = String(rawPath || '').trim().replace(/^["']|["']$/g, '');
  const resolved = candidate
    ? (path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(home, candidate))
    : path.join(home, 'Documents', defaultName);
  const rel = path.relative(home, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return resolved;
}

async function createExcelWorkbook({ outPath, sheetName = 'Sheet1', columns = ['Item', 'Amount'], rows = [['Sample A', 100], ['Sample B', 250]], addSumFormula = true }) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NEXUS Assistant';
  wb.created = new Date();
  const ws = wb.addWorksheet(sheetName);

  ws.addRow(columns);
  const hdr = ws.getRow(1);
  hdr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  hdr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } };

  for (const r of rows) ws.addRow(r);

  if (addSumFormula && rows.length > 0 && columns.length >= 2) {
    const colLetter = String.fromCharCode(64 + Math.min(26, columns.length));
    const endRow = rows.length + 1;
    const totalRow = new Array(columns.length).fill('');
    totalRow[0] = 'Total';
    totalRow[columns.length - 1] = { formula: `SUM(${colLetter}2:${colLetter}${endRow})` };
    const tr = ws.addRow(totalRow);
    tr.font = { bold: true };
  }

  ws.columns.forEach((col, i) => {
    const baseLen = String(columns[i] || '').length;
    col.width = Math.max(14, baseLen + 6);
  });

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await wb.xlsx.writeFile(outPath);
  return { ok: true, outPath, rows: rows.length, sheetName };
}

async function summarizeExcelWorkbook(filePath) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const summary = [];
  wb.eachSheet((ws) => {
    const preview = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber <= 5) {
        preview.push(row.values.slice(1).map((v) => {
          if (v && typeof v === 'object') {
            if (v.result != null) return v.result;
            if (v.formula) return '=' + v.formula;
          }
          return v;
        }));
      }
    });
    summary.push(`${ws.name} (${ws.rowCount} rows): ` + preview.map((r) => `[${r.join(', ')}]`).join(' | '));
  });
  return summary.join('\n');
}

function matchOfficeIntent(clean) {
  const xlCreate = clean.match(/^(?:create|make|generate|build)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:excel(?:\s+(?:spreadsheet|sheet|workbook|file))?|spreadsheet|workbook)(?:\s+(?:named|called)\s+["']?([^"'\\/:*?<>|]{2,60}?)["']?)?(?:\s+(?:with|for|about)\s+(.+))?$/i);
  if (xlCreate) {
    return {
      id: 'office_create_xlsx',
      category: 'office',
      title: 'Create Excel workbook via CodeAct',
      modify: true,
      confirm: false,
      firm: false,
      params: { name: (xlCreate[1] || 'NEXUS_Sheet').trim(), topic: (xlCreate[2] || '').trim() }
    };
  }

  const xlRead = clean.match(/^(?:read|summarize|check|inspect)\s+(?:the\s+)?(?:excel(?:\s+(?:spreadsheet|sheet|file))?|spreadsheet|workbook)\s+(.+)$/i);
  if (xlRead) {
    return {
      id: 'office_read_xlsx',
      category: 'office',
      title: 'Summarize Excel workbook',
      modify: false,
      confirm: false,
      firm: false,
      params: { rawPath: xlRead[1].trim() }
    };
  }

  const pdfExport = clean.match(/^(?:convert|export|save)\s+(.+?\.(?:docx?|pptx?|xlsx?)|(?:this|the|that)\s+(?:word\s+doc(?:ument)?|document|spreadsheet|presentation|file))\s+(?:to|as)\s+pdf$/i);
  if (pdfExport) {
    return {
      id: 'office_export_pdf',
      category: 'office',
      title: 'Export Office document to PDF',
      modify: true,
      confirm: false,
      firm: false,
      params: { rawPath: pdfExport[1].trim() }
    };
  }

  const docCreate = clean.match(/^(?:create|write|make)\s+(?:a\s+)?(?:new\s+)?(?:word\s+document|word\s+doc|document|report)(?:\s+(?:named|called)\s+["']?([^"'\\/:*?<>|]{2,60}?)["']?)?(?:\s+(?:about|saying|with)\s+(.+))?$/i);
  if (docCreate) {
    return {
      id: 'office_create_docx',
      category: 'office',
      title: 'Create Word document via COM',
      modify: true,
      confirm: false,
      firm: false,
      params: { name: (docCreate[1] || 'NEXUS_Document').trim(), body: (docCreate[2] || '').trim() }
    };
  }

  const pptCreate = clean.match(/^(?:create|make)\s+(?:a\s+)?(?:new\s+)?(?:powerpoint(?:\s+(?:presentation|deck|slides?))?|presentation|slide\s+deck)(?:\s+(?:named|called)\s+["']?([^"'\\/:*?<>|]{2,60}?)["']?)?(?:\s+(?:about|titled|on)\s+(.+))?$/i);
  if (pptCreate) {
    return {
      id: 'office_create_pptx',
      category: 'office',
      title: 'Create PowerPoint deck via COM',
      modify: true,
      confirm: false,
      firm: false,
      params: { name: (pptCreate[1] || 'NEXUS_Presentation').trim(), topic: (pptCreate[2] || '').trim() }
    };
  }

  return null;
}

async function runOfficeWorkflow(match, { homedir = os.homedir(), safeHomePath, defaultPs, execFn, shell, workingMemory }) {
  const p = match.params || {};

  if (match.id === 'office_create_xlsx') {
    const cleanName = String(p.name || 'NEXUS_Sheet').replace(/\.xlsx$/i, '') + '.xlsx';
    const outPath = safeOutFile(path.join('Documents', path.basename(cleanName)), cleanName, homedir);
    const res = await createExcelWorkbook({
      outPath,
      sheetName: 'Summary',
      columns: ['Item', 'Category', 'Amount'],
      rows: [
        [p.topic || 'Line Item 1', 'General', 100],
        ['Line Item 2', 'General', 250]
      ],
      addSumFormula: true
    });
    if (workingMemory) workingMemory.record({ lastFile: res.outPath, lastFolder: path.dirname(res.outPath) });
    if (shell && typeof shell.openPath === 'function') await shell.openPath(res.outPath).catch(() => {});
    return { ok: true, message: `Created Excel workbook "${path.basename(res.outPath)}" with SUM formula at ${res.outPath}.`, entity: { file: res.outPath } };
  }

  if (match.id === 'office_read_xlsx') {
    const target = safeHomePath(p.rawPath, homedir) || (workingMemory && workingMemory.get().lastFile);
    if (!target || !fs.existsSync(target)) return { ok: false, message: 'Excel file not found inside your home folder.' };
    const text = await summarizeExcelWorkbook(target);
    if (workingMemory) workingMemory.record({ lastFile: target });
    return { ok: true, message: `${path.basename(target)}:\n${text || 'Workbook empty.'}`, entity: { file: target } };
  }

  if (match.id === 'office_export_pdf') {
    let target = safeHomePath(p.rawPath, homedir);
    if ((!target || !fs.existsSync(target)) && workingMemory) target = workingMemory.get().lastFile;
    if (!target || !fs.existsSync(target)) return { ok: false, message: 'Source Word/Excel/PowerPoint document not found.' };
    const ext = path.extname(target).toLowerCase();
    const outPdf = target.slice(0, target.length - ext.length) + '.pdf';

    // Try native Windows Office COM ExportAsFixedFormat
    let ps = '';
    if (ext === '.docx' || ext === '.doc') {
      ps = "$w = New-Object -ComObject Word.Application; $d = $w.Documents.Open($env:NUS_SRC, $false, $true); $d.ExportAsFixedFormat($env:NUS_DST, 17); $d.Close($false); $w.Quit(); 'OK'";
    } else if (ext === '.xlsx' || ext === '.xls') {
      ps = "$x = New-Object -ComObject Excel.Application; $wb = $x.Workbooks.Open($env:NUS_SRC, $false, $true); $wb.ExportAsFixedFormat(0, $env:NUS_DST); $wb.Close($false); $x.Quit(); 'OK'";
    } else if (ext === '.pptx' || ext === '.ppt') {
      ps = "$pp = New-Object -ComObject PowerPoint.Application; $pr = $pp.Presentations.Open($env:NUS_SRC, $true, $false, $false); $pr.SaveAs($env:NUS_DST, 32); $pr.Close(); $pp.Quit(); 'OK'";
    }
    if (ps) {
      const r = await defaultPs(ps, { NUS_SRC: target, NUS_DST: outPdf }, 25000, execFn);
      if (r.ok && fs.existsSync(outPdf)) {
        if (workingMemory) workingMemory.record({ lastFile: outPdf });
        return { ok: true, message: `Exported PDF: ${outPdf}`, entity: { file: outPdf } };
      }
    }
    // LibreOffice fallback
    const lo = await execFn('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', path.dirname(outPdf), target], { timeout: 25000 });
    if (lo.ok && fs.existsSync(outPdf)) {
      if (workingMemory) workingMemory.record({ lastFile: outPdf });
      return { ok: true, message: `Converted to PDF via LibreOffice: ${outPdf}`, entity: { file: outPdf } };
    }
    return { ok: false, message: 'PDF export requires Microsoft Office Desktop or LibreOffice installed on this PC.' };
  }

  if (match.id === 'office_create_docx') {
    const cleanName = String(p.name || 'NEXUS_Document').replace(/\.docx$/i, '') + '.docx';
    const outPath = safeOutFile(path.join('Documents', path.basename(cleanName)), cleanName, homedir);
    const r = await defaultPs(
      "$w = New-Object -ComObject Word.Application; $d = $w.Documents.Add(); " +
      "$sel = $w.Selection; $sel.TypeText($env:NUS_BODY); " +
      "$d.SaveAs2($env:NUS_DST); $d.Close(); $w.Quit(); 'OK'",
      { NUS_DST: outPath, NUS_BODY: p.body || cleanName.replace(/\.docx$/i, '') }, 20000, execFn
    );
    if (r.ok && fs.existsSync(outPath)) {
      if (workingMemory) workingMemory.record({ lastFile: outPath });
      if (shell && typeof shell.openPath === 'function') await shell.openPath(outPath).catch(() => {});
      return { ok: true, message: `Created Word document at ${outPath}.`, entity: { file: outPath } };
    }
    return { ok: false, message: 'Creating .docx via COM requires Microsoft Word Desktop (or use a .md/.txt file).' };
  }

  if (match.id === 'office_create_pptx') {
    const cleanName = String(p.name || 'NEXUS_Presentation').replace(/\.pptx$/i, '') + '.pptx';
    const outPath = safeOutFile(path.join('Documents', path.basename(cleanName)), cleanName, homedir);
    const r = await defaultPs(
      "$pp = New-Object -ComObject PowerPoint.Application; $pr = $pp.Presentations.Add(); " +
      "$s = $pr.Slides.Add(1, 1); $s.Shapes.Title.TextFrame.TextRange.Text = $env:NUS_TOPIC; " +
      "$pr.SaveAs($env:NUS_DST); $pr.Close(); $pp.Quit(); 'OK'",
      { NUS_DST: outPath, NUS_TOPIC: p.topic || 'NEXUS Presentation' }, 20000, execFn
    );
    if (r.ok && fs.existsSync(outPath)) {
      if (workingMemory) workingMemory.record({ lastFile: outPath });
      return { ok: true, message: `Created PowerPoint deck at ${outPath}.`, entity: { file: outPath } };
    }
    return { ok: false, message: 'Creating .pptx via COM requires Microsoft PowerPoint Desktop installed.' };
  }

  return null;
}

module.exports = {
  createExcelWorkbook,
  summarizeExcelWorkbook,
  matchOfficeIntent,
  runOfficeWorkflow
};
