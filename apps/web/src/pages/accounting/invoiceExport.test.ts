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
    declared: { no: 'E 264562', date: '2026-09-01' },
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
    const ws = (await load()).getWorksheet('360')!;
    // No merged cells: headings are centred across their columns.
    expect(ws.model.merges).toEqual([]);
    // Letterhead, then the title under a heavy rule, with a little space between.
    expect(text(ws.getCell('A2').value)).toBe(company.nameKm);
    expect(ws.getCell('A2').alignment?.horizontal).toBe('centerContinuous');
    expect(ws.getCell('H2').alignment?.horizontal).toBe('centerContinuous');
    expect(ws.getCell('A3').value).toBe(company.nameEn);
    expect(text(ws.getCell('A4').value)).toBe('លេខអត្តសញ្ញាណកម្ម អតប (VATTIN) : K008-902404873');
    // Mixed text as printed: Khmer in the Khmer font, English, figures and symbols in Arial.
    const runs = (cell: string) =>
      (
        ws.getCell(cell).value as { richText: { text: string; font: { name: string } }[] }
      ).richText.map((p) => [p.text, p.font.name]);
    expect(runs('A4')).toEqual([
      ['លេខអត្តសញ្ញាណកម្ម អតប', 'Khmer OS Siemreap'],
      [' (VATTIN) : K008-902404873', 'Arial'],
    ]);
    expect(runs('A12')).toEqual([
      ['ឈ្មោះអតិថិជន', 'Khmer OS Muol Light'],
      [' / Customer:', 'Arial'], // bold
      [' ', 'Arial'],
      ['ជេអរ', 'Khmer OS Muol Light'],
    ]);
    expect(runs('D12')).toEqual([
      ['លេខវិក្កយបត្រ', 'Khmer OS Siemreap'],
      [' / Invoice No: ', 'Arial'],
    ]);
    // Taller rows for the customer, its English name and address, as in the sample sheet.
    expect([12, 13, 14].map((n) => ws.getRow(n).height)).toEqual([22.5, 19.5, 20.25]);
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
    expect(text(ws.getCell('A15').value)).toBe('COMMUNE KANDAL STUENG DISTRICT, KANDAL');
    // Shipment details as on the sample sheet: labels in D, values in G, from the row after
    // the blank one, whatever the address takes; the weight and rate as numbers.
    expect(ws.getCell('D15').value).toBe('GROSS WEIGHT: ');
    expect(ws.getCell('G15').value).toBe(16864.8);
    expect(ws.getCell('G15').numFmt).toMatch(/^#,##0\\?\s"KGS"$/);
    expect(ws.getCell('D16').value).toBe('VOLUME:');
    expect(ws.getCell('G16').value).toBe('12 CBM');
    expect(ws.getCell('D17').value).toBe('CTNR NO:');
    expect(ws.getCell('G17').value).toBe('CXDU2223299');
    expect(ws.getCell('D20').value).toBe('EXCHANGE RATE:');
    expect(ws.getCell('F20').value).toBe('1 USD =');
    expect(ws.getCell('G20').value).toBe(4100);
    expect(ws.getCell('G20').numFmt).toMatch(/^#,##0\\?\s"KHR"$/);
    expect(ws.getCell('D20').alignment?.horizontal).toBe('left');
    // The customer's side: VATTIN, shipper, consignee, HBL label and number, quantity.
    expect(text(ws.getCell('A16').value)).toBe('លេខ អតប (VATTIN) : L001-902501613');
    expect(ws.getCell('A17').value).toBe('SHIPPER: JR APPAREL CO., LTD.');
    expect(ws.getCell('A19').value).toBe('HBL:');
    expect(ws.getCell('B19').value).toBe('COSU6464276980');
    expect(ws.getCell('A20').value).toBe('QUANTITY: 1,150 CTNS');
    expect(ws.getColumn(1).width).toBe(4.14);
    expect(ws.getColumn(7).width).toBe(10.57);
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
      formula: 'ROUND(H28*G20,0)', // times the exchange rate's cell
      result: 1091420,
    });
    expect(ws.getCell('H28').font.size).toBe(10); // the grand total a size larger
    expect(ws.getCell('A30').value).toBe('Note: You can make payment by cross cheque to:');
    // Signatures at the page foot.
    const sig = ws.getColumn(1).values.indexOf('ហត្ថលេខា និង ឈ្មោះអ្នកទិញ');
    expect(sig).toBeGreaterThan(30);
    expect(ws.getCell(`H${sig}`).value).toBe('ហត្ថលេខា និង ឈ្មោះអ្នកលក់');
    // Pushed down by blank rows of about Excel's standard 15 pt, not a few tall ones.
    expect(ws.getRow(sig - 3).height).toBeGreaterThan(12);
    expect(ws.getRow(sig - 3).height).toBeLessThan(18);
  });

  it('moves an address that would run into the invoice number on to the next row', async () => {
    const customerAddress =
      'LOM ROAD, KAOH KNOR PREAEK ROKA, KANDAL STUENG, KANDAL PROVINCE, CAMBODIA';
    await exportInvoiceExcel({ ...tax, header: { ...tax.header, customerAddress } }, company);
    const ws = (await load()).getWorksheet('360')!;
    expect(text(ws.getCell('A14').value)).toBe(
      'អាស័យដ្ឋាន / Address: LOM ROAD, KAOH KNOR PREAEK ROKA,',
    );
    expect(text(ws.getCell('A15').value)).toBe('KANDAL STUENG, KANDAL PROVINCE, CAMBODIA');
  });

  it('shows the volume as NON for a shipment by air', async () => {
    await exportInvoiceExcel(tax, company);
    const sea = (await load()).getWorksheet('360')!;
    expect(sea.getCell('G16').value).toBe('12 CBM');
    await exportInvoiceExcel({ ...tax, header: { ...tax.header, transportMode: 'AIR' } }, company);
    const ws = (await load()).getWorksheet('360')!;
    expect(ws.getCell('G16').value).toBe('NON');
    // The house bill is a house air waybill by air.
    const labels = (w: typeof ws) =>
      Array.from({ length: 22 }, (_, i) => String(w.getCell(i + 1, 1).value ?? ''));
    expect(labels(sea)).toContain('HBL:');
    expect(labels(ws)).toContain('HAWB: COSU6464276980');
  });

  it('by air prints the Container No. as the FLIGHT NO, else the shipment’s flight no.', async () => {
    const flightLine = async (over: Record<string, string | null>) => {
      await exportInvoiceExcel(
        { ...tax, header: { ...tax.header, transportMode: 'AIR', ...over } },
        company,
      );
      const ws = (await load()).getWorksheet('360')!;
      return [`${ws.getCell('D17').value} ${ws.getCell('G17').value}`];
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
    const ws = (await load()).getWorksheet('D001')!;
    expect(ws.properties.tabColor).toEqual({ argb: 'FF00FFFF' });
    expect(ws.model.merges).toEqual([]);
    expect(ws.getCell('A2').value).toBe('DEBIT NOTE');
    expect(text(ws.getCell('A4').value)).toBe('CUSTOMER: JR APPAREL CO.,LTD');
    // DN NO and DN DATE: labels in C, values in F (sample sheet), columns as on it.
    expect(ws.getCell('C4').value).toBe('DN NO: ');
    expect(ws.getCell('F4').value).toBe('JR2609001');
    expect(ws.getCell('C5').value).toBe('DN DATE: ');
    expect(ws.getCell('F5').value).toBe('03-SEP-2026');
    expect([1, 3, 5, 6].map((c) => ws.getColumn(c).width)).toEqual([4.29, 6.86, 9.29, 12.43]);
    expect(text(ws.getCell('A6').value)).toBe('STUENG DISTRICT, KANDAL'); // the address's second row
    expect(ws.getCell('A7').value).toBe('SHIPPER: JR APPAREL CO., LTD.');
    // Shipment details: label and value in cells of their own (typed: no tax invoice here).
    expect(ws.getCell('C6').value).toBe('GROSS WEIGHT: ');
    expect(ws.getCell('F6').value).toBe(16864.8);
    expect(ws.getCell('C8').value).toBe('CTNR NO:');
    expect(ws.getCell('F8').value).toBe('CXDU2223299');
    expect(ws.getCell('A9').value).toBe('HBL:');
    expect(ws.getCell('B9').value).toBe('COSU6464276980');
    expect(ws.getCell('B12').value).toBe('DESCRIPTION');
    expect(ws.getCell('F13').value).toMatchObject({ formula: 'ROUND(C13*E13,2)', result: 260 });
    expect(ws.getCell('D15').value).toBe('GRAND TOTAL:');
    // Ruled round A–D, with no lines through "GRAND TOTAL:".
    expect(ws.getCell('B15').border?.left).toBeUndefined();
    expect(ws.getCell('D15').border?.right?.style).toBe('thin');
    expect(ws.getCell('F15').value).toMatchObject({ formula: 'SUM(F13:F14)', result: 295 });
    const foot = ws.getColumn(1).values.indexOf('Thank you for your supporting');
    expect(foot).toBeGreaterThan(30);
    expect(ws.getCell(`F${foot}`).value).toBe('AUTHORIZED SIGNATURE');
    expect(ws.getRow(foot - 1).height).toBeLessThan(18);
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
        declareDate: '2026-09-01',
        docs: Object.fromEntries(
          Object.entries(docs).map(([k, v]) => [
            k,
            v.map((d) => ({ ...d, total: d.totals.total })),
          ]),
        ),
      },
    ],
    others: [
      // Its bill of lading is a shipment's: that shipment's declare date.
      {
        id: 'o1',
        type: 'tax-invoices',
        number: 'GS26-361',
        status: 'ISSUED',
        date: '2026-09-30',
      },
      {
        id: 'o2',
        type: 'debit-notes',
        number: 'JR2609002',
        status: 'ISSUED',
        date: '2026-09-30',
      },
    ],
    docs: [
      tax,
      dis,
      dn,
      doc({
        ...tax,
        id: 'o1',
        number: 'GS26-361',
        accountingRecordId: null,
        declared: { no: 'E 245477', date: '2026-08-14' },
      }),
      doc({ ...dn, id: 'o2', number: 'JR2609002', accountingRecordId: null, declared: null }),
    ],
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
      '2026-10-03',
    );
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      '360',
      'D001',
      '361',
      'D002',
      'Statement INV',
      'Statement DN',
      'Receipts',
      'Checklist',
    ]);

    // The tax invoice (A–H) and disbursement (I–P) side by side, their totals on one row.
    const pair = wb.getWorksheet('360')!;
    expect(pair.model.merges).toEqual([]);
    expect(pair.getCell('A10').value).toBe('TAX INVOICE');
    expect(pair.getCell('I10').value).toBe('DISBURSEMENT');
    expect(text(pair.getCell('I2').value)).toBe(company.nameKm);
    expect(pair.getCell('P25').value).toMatchObject({ formula: 'N25', result: 539 });
    expect(pair.getCell('H27').value).toMatchObject({ formula: 'SUM(F24:F24)', result: 242 });
    expect(pair.getCell('P27').value).toMatchObject({ formula: 'SUM(P24:P25)', result: 616 });
    // The disbursement's shipment details point at the tax invoice's, as on the sample sheet.
    expect(pair.getCell('O13').value).toMatchObject({ formula: 'G13', result: '03-SEP-2026' });
    expect(pair.getCell('L15').value).toMatchObject({ formula: 'D15' });
    expect(pair.getCell('O15').value).toMatchObject({ formula: 'G15', result: 16864.8 });
    expect(pair.getCell('I17').value).toMatchObject({ formula: 'A17' });
    expect(pair.getCell('O12').value).toBe('DIS403'); // its own number
    expect(pair.getColumn(15).width).toBe(11);
    // The debit note of the same shipment points at the tax invoice's sheet for its details,
    // and at the disbursement's for its date and house bill (sample sheet).
    const dnWs = wb.getWorksheet('D001')!;
    expect(dnWs.getCell('A7').value).toMatchObject({ formula: "'360'!A17" }); // SHIPPER
    expect(dnWs.getCell('A9').value).toMatchObject({ formula: "'360'!I19", result: 'HBL:' });
    expect(dnWs.getCell('B9').value).toMatchObject({
      formula: "'360'!J19",
      result: 'COSU6464276980',
    });
    expect(dnWs.getCell('F5').value).toMatchObject({ formula: "'360'!O13", result: '03-SEP-2026' });
    expect(dnWs.getCell('C6').value).toMatchObject({ formula: "'360'!D15" });
    expect(dnWs.getCell('F6').value).toMatchObject({ formula: "'360'!G15", result: 16864.8 });
    expect(dnWs.getCell('F4').value).toBe('JR2609001'); // its own number
    // The disbursement's grand total a size larger, as the tax invoice's.
    expect(pair.getCell('P29').font.size).toBe(10);
    const sig = pair.getColumn(9).values.indexOf('ហត្ថលេខា និង ឈ្មោះអ្នកទិញ');
    expect(pair.getCell(`A${sig}`).value).toBe('ហត្ថលេខា និង ឈ្មោះអ្នកទិញ');
    expect(pair.pageSetup.printArea).toBe(`A1:P${sig + 2}`);

    // The declare no. and its date beside each sheet, outside what prints.
    expect(pair.getCell('Q12').value).toBe('E 264562');
    expect(pair.getCell('Q13').value).toEqual(new Date('2026-09-01T00:00:00Z'));
    expect(pair.getCell('Q13').numFmt).toBe('dd\\-mmm\\-yy');
    expect(dnWs.getCell('G4').value).toBe('E 264562');
    expect(dnWs.getCell('G5').value).toEqual(new Date('2026-09-01T00:00:00Z'));
    expect(dnWs.pageSetup.printArea).toMatch(/^A1:F\d+$/);
    const alone = wb.getWorksheet('361')!;
    expect(alone.getCell('I12').value).toBe('E 245477');
    expect(alone.pageSetup.printArea).toMatch(/^A1:H\d+$/);
    expect(wb.getWorksheet('D002')!.getCell('G4').value).toBeNull();

    const st = wb.getWorksheet('Statement INV')!;
    expect(text(st.getCell('A2').value)).toBe(company.nameKm); // the invoice's letterhead
    expect(st.getCell('A8').value).toBe('Account Statement');
    expect(st.getCell('A9').value).toBe('Date: 01-09-2026 ~ 30-09-2026');
    expect(st.getCell('A11').value).toBe('CUSTOMER: JR APPAREL CO., LTD.');
    expect(st.getCell('C14').value).toBe('INV Number');
    // Date, numbers and REF point at the documents' cells (sample sheet).
    expect(st.getCell('B16').value).toMatchObject({ formula: "'360'!G13", result: '03-SEP-2026' });
    expect(st.getCell('C16').value).toMatchObject({ formula: "'360'!G12", result: 'GS26-360' });
    expect(st.getCell('D16').value).toMatchObject({ formula: "'360'!O12", result: 'DIS403' });
    expect(st.getCell('E16').value).toMatchObject({ formula: "'360'!B19" });
    expect(st.getCell('B16').numFmt).toBe('dd\\-mmm\\-yyyy');
    expect(st.getCell('G16').value).toMatchObject({
      formula: "SUM('360'!H29,'360'!P29)",
      result: 882.2,
    });
    expect(text(st.getCell('B18').value)).toBe('BALANCE AS  SEP-2026');
    expect(st.getCell('G18').value).toMatchObject({ formula: 'SUM(G16:G17)', result: 882.2 });
    expect(st.getCell('A18').border?.bottom?.style).toBe('thick');
    expect(st.pageSetup.printTitlesRow).toBe('14:14');
    expect(st.views[0]).toMatchObject({ style: 'pageBreakPreview' });

    const sd = wb.getWorksheet('Statement DN')!;
    expect(sd.getCell('A3').value).toBe('Account Statement'); // no letterhead
    expect(sd.getCell('B11').value).toMatchObject({ formula: "'D001'!F5" });
    expect(sd.getCell('C11').value).toMatchObject({ formula: "'D001'!F4", result: 'JR2609001' });
    expect(sd.getCell('D11').value).toMatchObject({ formula: "'D001'!B9" });
    expect(sd.getCell('F11').value).toMatchObject({ formula: "'D001'!F15", result: 295 });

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

    // Handed over in October: one row per set, named by its tax invoice.
    const cl = wb.getWorksheet('Checklist')!;
    expect(cl.getCell('B3').value).toBe('JR APPAREL CO., LTD.');
    expect(cl.getCell('B5').value).toBe('IMPORT & EXPORT SHIPMENT CHECKLIST');
    expect(cl.getCell('E5').value).toBe('OCTOBER - 2026');
    expect(cl.getCell('C7').value).toBe('DECLARE / BL NO.');
    expect(cl.getCell('B8').value).toBe('GS26-360');
    // The declare date, not the invoice date; NON where there is none.
    expect(cl.getCell('D8').value).toEqual(new Date('2026-09-01T00:00:00Z'));
    expect(cl.getCell('D9').value).toEqual(new Date('2026-08-14T00:00:00Z'));
    expect(cl.getCell('B10').value).toBe('JR2609002');
    expect(cl.getCell('D10').value).toBe('NON');
    expect(cl.getCell('D8').numFmt).toBe('dd\\-mmm\\-yy');
    expect(cl.getCell('B11').value).toMatchObject({ formula: 'COUNTA(B8:B10)', result: 3 });
    expect(cl.getCell('A22').value).toBe("PREPARER'S SIGNATURE");
    expect(cl.getCell('D22').value).toBe("RECEIVER'S SIGNATURE");
    expect(cl.pageSetup.printArea).toBe('A1:E22');
  });

  it('breaks the shared sheet into two pages', async () => {
    const wb = new ExcelJS.Workbook();
    buildPackWorkbook(wb, pack, company, null, '2026-09', ['docs'], '2026-10-03');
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
    buildPackWorkbook(wb, pack, company, null, '2026-09', ['st-INVOICE'], '2026-10-03');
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
    buildPackWorkbook(wb, jr, company, null, '2026-09', ['docs', 'st-INVOICE'], '2026-10-03');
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
    expect(st.getCell('E16').value).toMatchObject({ formula: "'360'!B19" });
    expect(st.getCell('F16').value).toMatchObject({
      formula: "'360'!H29",
      result: 266.2,
    });
    expect(st.getCell('G16').value).toMatchObject({
      formula: "'360'!P29",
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
