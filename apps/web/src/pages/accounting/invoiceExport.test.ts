import ExcelJS from 'exceljs';
import { describe, expect, it, vi } from 'vitest';
import type { BillingDoc, BillingPack } from '@gs/shared';

const saved: { blob?: Blob; name?: string } = {};
vi.mock('../../lib/files', () => ({
  saveBlob: (blob: Blob, name: string) => Object.assign(saved, { blob, name }),
}));
// No logo in the test: the export goes on without it.
vi.stubGlobal(
  'fetch',
  vi.fn(async () => ({ ok: false })),
);
const { exportInvoiceExcel, invoiceFileName } = await import('./invoiceExport');
const { buildPackWorkbook, packFileName } = await import('./packExport');

const company = {
  nameKm: 'ក្រុមហ៊ុន ហ្គ្រេតហ្វ៊ូល សឹលូសិន (ខេមបូឌា) ឯ.ក',
  nameEn: 'GRATEFUL SOLUTIONS (CAMBODIA) CO., LTD.',
  vattin: 'K008-902404873',
  bankName: 'KB PRASAC BANK PLC',
  bankAccountName: 'GRATEFUL SOLUTIONS (CAMBODIA) CO.,LTD.',
  bankAccountNo: '033 754 230 001',
};

const header = {
  customerNameKm: 'ជេអរ',
  customerNameEn: 'JR APPAREL CO.,LTD',
  customerAddress: 'KAOH KNOR VILLAGE PREAEK ROKA COMMUNE KANDAL STUENG DISTRICT, KANDAL',
  customerVattin: 'L001-902501613',
  shipper: 'JR APPAREL CO., LTD.',
  consignee: 'CHAPTERONE SPORTSWEAR',
  hbl: 'COSU6464276980',
  pkgs: '1,150 CTNS',
  grossWeightKg: '16864.8',
  volumeCbm: '12',
  containerNo: 'CXDU2223299',
  pol: 'PNH PORT',
  pod: 'USA',
  exchangeRate: '4100',
  billTo: 'JR APPAREL CO.,LTD',
  address: 'KAOH KNOR VILLAGE PREAEK ROKA COMMUNE KANDAL STUENG DISTRICT, KANDAL',
};

const line = (lineNo: number, description: string, unitPrice: string, vat: string) => ({
  id: String(lineNo),
  lineNo,
  description,
  qty: '1',
  unit: '45H',
  unitPrice,
  subtotal: unitPrice,
  vat,
  amount: String(Number(unitPrice) + Number(vat)),
  mark: null,
});

const doc = (over: Partial<BillingDoc>) =>
  ({
    id: 'x',
    status: 'ISSUED',
    date: '2026-09-03',
    clientId: 'c',
    clientCode: 'JR',
    clientName: 'JR Apparel',
    accountingRecordId: 'r1',
    declareNo: 'E 264562',
    header,
    ...over,
  }) as BillingDoc;

const tax = doc({
  id: 't',
  type: 'tax-invoices',
  number: 'GS26-360',
  lines: [line(1, 'EXPORT PROCESSING FEE', '242', '24.2')],
  totals: {
    subtotal: '242',
    vat: '24.2',
    total: '266.2',
    subtotalKhr: '992200',
    vatKhr: '99220',
    totalKhr: '1091420',
  },
});
const dis = doc({
  id: 'd',
  type: 'disbursements',
  number: 'DIS403',
  lines: [line(1, 'LOLO AT PORT', '77', '0'), line(2, 'HBL FEE', '539', '0')],
  totals: { subtotal: '616', vat: '0', total: '616' },
});
const dn = doc({
  id: 'n',
  type: 'debit-notes',
  number: 'JR2609001',
  lines: [line(1, 'TRUCKING FEE', '260', '0'), line(2, 'HANDLING FEE', '35', '0')],
  totals: { subtotal: '295', vat: '0', total: '295' },
});

async function load() {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(
    await new Promise<ArrayBuffer>((resolve) => {
      const fr = new FileReader(); // jsdom's Blob has no arrayBuffer()
      fr.onload = () => resolve(fr.result as ArrayBuffer);
      fr.readAsArrayBuffer(saved.blob!);
    }),
  );
  return wb;
}
const text = (v: ExcelJS.CellValue) =>
  typeof v === 'string' ? v : (v as ExcelJS.CellRichTextValue).richText.map((t) => t.text).join('');

describe('Invoice Excel', () => {
  it('exports a tax invoice laid out like its printed sheet', async () => {
    await exportInvoiceExcel(tax, company);
    expect(saved.name).toBe('GS26-360.xlsx');
    const ws = (await load()).getWorksheet('GS26-360')!;
    // No merged cells: headings are centred across their columns.
    expect(ws.model.merges).toEqual([]);
    // Letterhead, then the title under a heavy rule, with a little space between.
    expect(ws.getCell('A2').value).toBe(company.nameKm);
    expect(ws.getCell('A2').alignment?.horizontal).toBe('centerContinuous');
    expect(ws.getCell('H2').alignment?.horizontal).toBe('centerContinuous');
    expect(ws.getCell('A3').value).toBe(company.nameEn);
    expect(text(ws.getCell('A4').value)).toBe('លេខអត្តសញ្ញាណកម្ម អតប (VATTIN) : K008-902404873');
    // Mixed text as printed: Khmer in the Khmer font, English and figures in Arial.
    expect(
      (
        ws.getCell('A4').value as { richText: { text: string; font: { name: string } }[] }
      ).richText.map((p) => [p.text, p.font.name]),
    ).toEqual([
      ['លេខអត្តសញ្ញាណកម្ម អតប (', 'Khmer OS Siemreap'],
      ['VATTIN) : K008-902404873', 'Arial'],
    ]);
    expect(ws.getCell('H1').value).toBeNull(); // issued: no DRAFT mark
    expect(ws.getCell('A8').border?.top?.style).toBe('thick');
    expect(ws.getCell('A8').value).toBeNull();
    expect(ws.getCell('A9').value).toBe('វិក្កយបត្រអាករ');
    expect(ws.getCell('A10').value).toBe('TAX INVOICE');
    // Customer on the left; the invoice on the right from D, its number and date values lined up in G.
    expect(text(ws.getCell('A13').value)).toBe('JR APPAREL CO.,LTD');
    expect(text(ws.getCell('D12').value)).toBe('លេខវិក្កយបត្រ / Invoice No: ');
    expect(ws.getCell('G12').value).toBe('GS26-360');
    expect(text(ws.getCell('D13').value)).toBe('កាលបរិច្ឆេទ / Invoice Date: ');
    expect(ws.getCell('G13').value).toBe('03-SEP-2026');
    // A long address takes a second row rather than a merged, wrapped cell.
    expect(text(ws.getCell('A14').value)).toMatch(/^អាស័យដ្ឋាន \/ Address: KAOH KNOR/);
    expect(text(ws.getCell('A15').value)).toBe('STUENG DISTRICT, KANDAL');
    expect(ws.getCell('D16').value).toBe('GROSS WEIGHT: 16,864.80 KGS');
    expect(ws.getCell('D21').value).toBe('EXCHANGE RATE: 1 USD = 4,100 KHR');
    expect(ws.getCell('D21').alignment?.horizontal).toBe('left');
    // Two-line headings between 2px rules; lines with formulas.
    expect(text(ws.getCell('B23').value)).toBe('បរិយាយមុខទំនិញ\nDescription');
    expect(ws.getCell('B23').border?.top?.style).toBe('medium');
    expect(ws.getCell('B24').value).toBe('EXPORT PROCESSING FEE');
    expect(ws.getCell('F24').value).toMatchObject({ formula: 'ROUND(C24*E24,2)', result: 242 });
    expect(ws.getCell('G24').value).toMatchObject({ formula: 'ROUND(F24*0.1,2)', result: 24.2 });
    expect(ws.getCell('H24').value).toMatchObject({ formula: 'F24+G24', result: 266.2 });
    // Totals between double rules, KHR and USD.
    expect(text(ws.getCell('C26').value)).toBe('សរុប SUB TOTAL');
    expect(ws.getCell('A26').border?.top?.style).toBe('double');
    expect(ws.getCell('H26').value).toMatchObject({ formula: 'SUM(F24:F24)', result: 242 });
    expect(ws.getCell('H27').value).toMatchObject({ formula: 'SUM(G24:G24)', result: 24.2 });
    expect(ws.getCell('H28').value).toMatchObject({ formula: 'H26+H27', result: 266.2 });
    expect(ws.getCell('F28').value).toMatchObject({
      formula: 'ROUND(H28*4100,0)',
      result: 1091420,
    });
    expect(ws.getCell('A30').value).toBe('Note: You can make payment by cross cheque to:');
    // Signatures at the page foot.
    const sig = ws.getColumn(1).values.indexOf('ហត្ថលេខា និង ឈ្មោះអ្នកទិញ');
    expect(sig).toBeGreaterThan(30);
    expect(ws.getCell(`H${sig}`).value).toBe('ហត្ថលេខា និង ឈ្មោះអ្នកលក់');
    expect(ws.getRow(sig - 3).height).toBeGreaterThan(40);
  });

  it('shows the volume as NON for a shipment by air', async () => {
    await exportInvoiceExcel(tax, company);
    const sea = (await load()).getWorksheet('GS26-360')!;
    expect(sea.getCell('D17').value).toBe('VOLUME: 12 CBM');
    await exportInvoiceExcel({ ...tax, header: { ...tax.header, transportMode: 'AIR' } }, company);
    const ws = (await load()).getWorksheet('GS26-360')!;
    expect(ws.getCell('D17').value).toBe('VOLUME: NON');
    // The house bill is a house air waybill by air.
    const labels = (w: typeof ws) =>
      Array.from({ length: 22 }, (_, i) => String(w.getCell(i + 1, 1).value ?? ''));
    expect(labels(sea)).toContain('HBL: COSU6464276980');
    expect(labels(ws)).toContain('HAWB: COSU6464276980');
  });

  it('by air prints the Container No. as the FLIGHT NO, else the shipment’s flight no.', async () => {
    const flightLine = async (over: Record<string, string | null>) => {
      await exportInvoiceExcel(
        { ...tax, header: { ...tax.header, transportMode: 'AIR', ...over } },
        company,
      );
      const found: string[] = [];
      (await load()).getWorksheet('GS26-360')!.eachRow((row) =>
        row.eachCell((c) => {
          if (String(c.value).startsWith('FLIGHT NO')) found.push(String(c.value));
        }),
      );
      return found;
    };
    expect(await flightLine({ containerNo: 'cx607', flightNo: 'CZ 3054' })).toEqual([
      'FLIGHT NO: CX607',
    ]);
    expect(await flightLine({ containerNo: null, flightNo: 'CZ 3054' })).toEqual([
      'FLIGHT NO: CZ 3054',
    ]);
  });

  it('exports a draft disbursement at VAT 0%, marked DRAFT', async () => {
    const draft = { ...dis, status: 'DRAFT', number: null } as BillingDoc;
    expect(invoiceFileName(draft)).toBe('Disbursement_JR_draft');
    await exportInvoiceExcel(draft, company);
    const ws = (await load()).worksheets[0]!;
    expect(ws.getCell('A10').value).toBe('DISBURSEMENT');
    expect(ws.getCell('H1').value).toBe('DRAFT');
    expect(ws.getCell('G24').value).toBe('-');
    expect(ws.getCell('H25').value).toMatchObject({ formula: 'F25', result: 539 });
    expect(ws.getCell('H27').value).toMatchObject({ formula: 'SUM(H24:H25)', result: 616 });
    expect(ws.getCell('H28').value).toBe('-');
    expect(ws.getCell('H29').value).toMatchObject({ formula: 'H27', result: 616 });
  });

  it('exports a debit note like its printed sheet', async () => {
    await exportInvoiceExcel(dn, company);
    expect(saved.name).toBe('JR2609001.xlsx');
    const ws = (await load()).getWorksheet('JR2609001')!;
    expect(ws.model.merges).toEqual([]);
    expect(ws.getCell('A2').value).toBe('DEBIT NOTE');
    expect(text(ws.getCell('A4').value)).toBe('CUSTOMER: JR APPAREL CO.,LTD');
    // DN NO and DN DATE: labels from C, both values lined up in E.
    expect(ws.getCell('C4').value).toBe('DN NO: ');
    expect(ws.getCell('E4').value).toBe('JR2609001');
    expect(ws.getCell('C5').value).toBe('DN DATE: ');
    expect(ws.getCell('E5').value).toBe('03-SEP-2026');
    expect(text(ws.getCell('A6').value)).toBe('DISTRICT, KANDAL'); // the address's second row
    expect(ws.getCell('A7').value).toBe('SHIPPER: JR APPAREL CO., LTD.');
    expect(ws.getCell('B13').value).toBe('DESCRIPTION');
    expect(ws.getCell('F14').value).toMatchObject({ formula: 'ROUND(C14*E14,2)', result: 260 });
    expect(ws.getCell('D16').value).toBe('GRAND TOTAL:');
    // Ruled round A–D, with no lines through "GRAND TOTAL:".
    expect(ws.getCell('B16').border?.left).toBeUndefined();
    expect(ws.getCell('D16').border?.right?.style).toBe('thin');
    expect(ws.getCell('F16').value).toMatchObject({ formula: 'SUM(F14:F15)', result: 295 });
    expect(ws.getCell('A19').value).toBe('Thank you for your supporting');
    expect(ws.getCell('F19').value).toBe('AUTHORIZED SIGNATURE');
  });
});

describe('Month pack Excel', () => {
  const docs = { 'tax-invoices': [tax], disbursements: [dis], 'debit-notes': [dn] };
  const pack = {
    client: {
      id: 'c',
      code: 'JR',
      name: 'JR Apparel',
      legalName: 'JR Apparel Co., Ltd.',
      address: 'Kaoh Knor Village',
    },
    month: '2026-09',
    rows: [
      {
        recordId: 'r1',
        invDate: '2026-09-02',
        declareNo: 'E 264562',
        docs: Object.fromEntries(
          Object.entries(docs).map(([k, v]) => [
            k,
            v.map((d) => ({ ...d, total: d.totals.total })),
          ]),
        ),
      },
    ],
    others: [],
    docs: [tax, dis, dn],
    statements: {
      INVOICE: {
        kind: 'INVOICE',
        lines: [
          {
            date: '2026-09-03',
            invNo: 'GS26-360',
            disNo: 'DIS403',
            dnNo: null,
            ref: 'COSU6464276980',
            amount: '882.2',
          },
        ],
        total: '882.2',
        received: '0',
        balance: '882.2',
        receipts: [],
        drafts: 0,
      },
      DEBIT_NOTE: {
        kind: 'DEBIT_NOTE',
        lines: [
          {
            date: '2026-09-03',
            invNo: null,
            disNo: null,
            dnNo: 'JR2609001',
            ref: 'COSU6464276980',
            amount: '295',
          },
        ],
        total: '295',
        received: '0',
        balance: '295',
        receipts: [],
        drafts: 0,
      },
    },
    summary: { drafts: 0 },
  } as unknown as BillingPack;

  it('builds the printed pack as sheets, the statements linked by formulas', () => {
    expect(packFileName('JR', '2026-09')).toBe('JR_SEP-2026_Pack');
    const wb = new ExcelJS.Workbook();
    buildPackWorkbook(
      wb,
      pack,
      company,
      null,
      '2026-09',
      ['docs', 'st-INVOICE', 'st-DEBIT_NOTE', 'receipts', 'checklist'],
      'Lycheng',
      '2026-10-03',
    );
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'GS26-360 & DIS403',
      'JR2609001',
      'Statement INV',
      'Statement DN',
      'Receipts',
      'Checklist',
    ]);

    // The tax invoice (A–H) and disbursement (I–P) side by side, their totals on one row.
    const pair = wb.getWorksheet('GS26-360 & DIS403')!;
    expect(pair.model.merges).toEqual([]);
    expect(pair.getCell('A10').value).toBe('TAX INVOICE');
    expect(pair.getCell('I10').value).toBe('DISBURSEMENT');
    expect(pair.getCell('I2').value).toBe(company.nameKm);
    expect(pair.getCell('P25').value).toMatchObject({ formula: 'N25', result: 539 });
    expect(pair.getCell('H27').value).toMatchObject({ formula: 'SUM(F24:F24)', result: 242 });
    expect(pair.getCell('P27').value).toMatchObject({ formula: 'SUM(P24:P25)', result: 616 });
    expect(pair.getCell('I40').value).toBe('ហត្ថលេខា និង ឈ្មោះអ្នកទិញ');
    expect(pair.pageSetup.printArea).toBe('A1:P42');

    const st = wb.getWorksheet('Statement INV')!;
    expect(st.getCell('A2').value).toBe(company.nameKm); // the invoice's letterhead
    expect(st.getCell('A8').value).toBe('Account Statement');
    expect(st.getCell('A9').value).toBe('Date: 01-09-2026 ~ 30-09-2026');
    expect(st.getCell('A11').value).toBe('CUSTOMER: JR APPAREL CO., LTD.');
    expect(st.getCell('C14').value).toBe('INV Number');
    expect(st.getCell('C16').value).toBe('GS26-360');
    expect(st.getCell('B16').numFmt).toBe('dd\\-mmm\\-yyyy');
    expect(st.getCell('G16').value).toMatchObject({
      formula: "SUM('GS26-360 & DIS403'!H29,'GS26-360 & DIS403'!P29)",
      result: 882.2,
    });
    expect(text(st.getCell('B18').value)).toBe('BALANCE AS  SEP-2026');
    expect(st.getCell('G18').value).toMatchObject({ formula: 'SUM(G16:G17)', result: 882.2 });
    expect(st.getCell('A18').border?.bottom?.style).toBe('thick');
    expect(st.pageSetup.printTitlesRow).toBe('14:14');
    expect(st.views[0]).toMatchObject({ style: 'pageBreakPreview' });

    const sd = wb.getWorksheet('Statement DN')!;
    expect(sd.getCell('A3').value).toBe('Account Statement'); // no letterhead
    expect(sd.getCell('C11').value).toBe('JR2609001');
    expect(sd.getCell('F11').value).toMatchObject({ formula: "'JR2609001'!F16", result: 295 });

    // Both balances due: an advance receipt for each, the invoices one with the letterhead.
    const or = wb.getWorksheet('Receipts')!;
    expect(or.getCell('A2').value).toBe(company.nameEn);
    expect(or.getCell('A6').value).toBe('OFFICIAL RECEIPT');
    expect(or.getCell('A8').value).toBe('Received from');
    expect(or.getCell('C8').value).toBe(': JR APPAREL CO., LTD.');
    expect(or.getCell('H8').value).toBe('30-Sep-26');
    expect(or.getCell('D9').value).toBe(882.2);
    expect(or.getCell('C10').value).toMatch(/^: EIGHT HUNDRED EIGHTY TWO DOLLARS/);
    expect(or.getCell('C11').value).toBe(': SEP-2026');
    expect(or.getCell('C12').value).toBe(':  ☐ BANK      ☐ CASH      ☐ CHEQUE');
    expect(or.getColumn(1).values.filter((v) => v === 'OFFICIAL RECEIPT')).toHaveLength(2);

    const cl = wb.getWorksheet('Checklist')!;
    expect(text(cl.getCell('A3').value)).toBe('To: JR APPAREL CO., LTD.');
    expect(cl.getCell('B6').value).toBe('DOC NO');
    expect(cl.getCell('B7').value).toBe('GS26-360 · DIS403 · JR2609001');
    expect(cl.getCell('D7').numFmt).toBe('dd\\-mm\\-yyyy');
  });

  it('breaks the shared sheet into two pages', async () => {
    const wb = new ExcelJS.Workbook();
    buildPackWorkbook(wb, pack, company, null, '2026-09', ['docs'], '', '2026-10-03');
    const { workbookBlob } = await import('./invoiceExport');
    const blob = await workbookBlob(wb);
    const buf = await new Promise<ArrayBuffer>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result as ArrayBuffer);
      fr.readAsArrayBuffer(blob);
    });
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(buf);
    const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    expect(xml).toContain(
      '<colBreaks count="1" manualBreakCount="1"><brk id="8" max="1048575" man="1"/></colBreaks>',
    );
    expect(await zip.file('xl/worksheets/sheet2.xml')!.async('string')).not.toContain('colBreaks');
    // Still a workbook Excel can open.
    const back = new ExcelJS.Workbook();
    await back.xlsx.load(buf);
    expect(back.worksheets[0]!.getCell('I10').value).toBe('DISBURSEMENT');
  });

  it('exports only the parts asked for', () => {
    const wb = new ExcelJS.Workbook();
    buildPackWorkbook(wb, pack, company, null, '2026-09', ['st-INVOICE'], '', '2026-10-03');
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Statement INV']);
    // No document sheets: the statement keeps the amounts as values.
    expect(wb.getWorksheet('Statement INV')!.getCell('G16').value).toBe(882.2);
  });

  it('JR: the invoice statement has Amount Invoice / Amount Dis / Total columns', () => {
    const line = { ...pack.statements.INVOICE!.lines[0]!, invAmount: '266.2', disAmount: '616' };
    const jr = {
      ...pack,
      amountColumns: true,
      statements: {
        ...pack.statements,
        INVOICE: {
          ...pack.statements.INVOICE!,
          lines: [
            line,
            {
              ...line,
              date: '2026-09-30',
              invNo: null,
              disNo: 'DIS469',
              ref: 'SHSIN6100043',
              invAmount: null,
              disAmount: '472',
              amount: '472',
            },
          ],
          total: '1354.2',
        },
      },
    } as BillingPack;
    const wb = new ExcelJS.Workbook();
    buildPackWorkbook(wb, jr, company, null, '2026-09', ['docs', 'st-INVOICE'], '', '2026-10-03');
    const st = wb.getWorksheet('Statement INV')!;
    expect(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map((c) => st.getCell(`${c}14`).value)).toEqual(
      [
        'NO:',
        'DATE',
        'INV NUMBER',
        'DIS NUMBER',
        'REF #',
        'AMOUNT INV (USD)',
        'AMOUNT DIS (USD)',
        'TOTAL:',
      ],
    );
    expect(st.getCell('E16').value).toBe('COSU6464276980');
    expect(st.getCell('F16').value).toMatchObject({
      formula: "'GS26-360 & DIS403'!H29",
      result: 266.2,
    });
    expect(st.getCell('G16').value).toMatchObject({
      formula: "'GS26-360 & DIS403'!P29",
      result: 616,
    });
    expect(st.getCell('H16').value).toMatchObject({ formula: 'SUM(F16:G16)', result: 882.2 });
    // A line with no tax invoice: a dash in its column.
    expect(st.getCell('F17').value).toBe('-');
    expect(st.getCell('G17').value).toBe(472);
    expect(st.getCell('H17').value).toMatchObject({ formula: 'SUM(F17:G17)', result: 472 });
    expect(text(st.getCell('B19').value)).toBe('BALANCE AS  SEP-2026');
    expect(st.getCell('H19').value).toMatchObject({ formula: 'SUM(H16:H18)', result: 1354.2 });
  });
});
