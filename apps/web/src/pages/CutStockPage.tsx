import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CUT_STOCK_CATEGORIES, CUT_STOCK_CATEGORY_LABEL } from '@gs/shared';
import { useAuth } from '../auth/AuthProvider';
import {
  useCdcMasterLists,
  useCutStock,
  useSaveCdcMasterList,
  useCutStockColumnValues,
  useLookups,
} from '../features/hooks';
import { HeaderFilter } from '../components/HeaderFilter';
import { useHeaderFilters } from '../components/useHeaderFilters';
import { TableState, ui } from '../components/ui';
import { SearchBox } from '../components/SearchBox';
import { StatTile, StatTiles } from '../components/StatTiles';
import { useToast } from '../components/Toast';
import { downloadFile } from '../lib/files';
import { fmtMoney, fmtNum, fmtPct } from '../lib/format';
import { CutStockItemModal } from './cutstock/CutStockItemModal';
import { ImportModal } from './cutstock/ImportModal';
import { MasterListModal } from './cutstock/MasterListModal';
import { listState, todayIso } from './cutstock/masterLists';
import { PlansMoreMenu } from './plans/PlansMoreMenu';

const COND_STYLE = {
  OK: { color: 'var(--status-completed-fg)' },
  CHECK: { color: 'var(--status-exception-fg)' },
} as const;

const num = (decimals?: number) =>
  ({ kind: 'number', format: (v: string) => fmtNum(v, decimals) }) as const;
/** The table's columns, keyed as the API's header filters (cutstock/service.ts CUT_COLUMNS). */
const COLS: {
  key: string;
  label: string;
  kind?: 'number' | 'date';
  format?: (v: string) => string;
}[] = [
  { key: 'lineNo', label: 'No', kind: 'number' },
  { key: 'name', label: 'Item' },
  { key: 'newOrUsed', label: 'Type' },
  { key: 'unit', label: 'Unit' },
  { key: 'qty', label: 'Quantity', ...num() },
  { key: 'unitPrice', label: 'Unit Price', ...num(2) },
  { key: 'totalPrice', label: 'Total Price', ...num(2) },
  { key: 'importedQty', label: 'Imported Qty', ...num() },
  { key: 'importedValue', label: 'Imported Price', ...num(2) },
  { key: 'importedNw', label: 'N.W', ...num(2) },
  { key: 'balance', label: 'Balance', ...num() },
  { key: 'balancePct', label: 'Balance %', kind: 'number', format: (v) => fmtPct(v) },
  { key: 'condition', label: 'Condition' },
  { key: 'declareRef', label: 'Declare No' },
];
/** The list picker's "every list" value. */
const ALL = 'all';

export function CutStockPage() {
  const { can, user } = useAuth();
  const toast = useToast();
  const lookups = useLookups();
  const [params, setParams] = useSearchParams();
  const [openItem, setOpenItem] = useState<string | 'new' | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [editingList, setEditingList] = useState(false);

  const clients = useMemo(() => lookups.data?.clients ?? [], [lookups.data]);
  const clientId = params.get('clientId') ?? '';
  // Default to the first client (JR in the seed) once lookups arrive.
  useEffect(() => {
    if (!clientId && clients.length) setParams({ clientId: clients[0]!.id }, { replace: true });
  }, [clientId, clients, setParams]);
  const q = params.get('q') ?? '';
  const category = params.get('category') ?? '';
  const condition = params.get('condition') ?? '';
  const sort = params.get('sort') ?? 'lineNo';
  const header = useHeaderFilters(params, setParams);
  // The client's CDC master lists (old licence, renewal…): one picked, else its current one.
  const lists = useCdcMasterLists(clientId);
  const listParam = params.get('list') ?? '';
  const allLists = listParam === ALL;
  const selectedList = allLists
    ? undefined
    : (lists.data?.find((l) => l.id === listParam) ??
      lists.data?.find((l) => l.current) ??
      lists.data?.[0]);
  const today = todayIso();
  const query = {
    clientId,
    masterListId: selectedList?.id,
    q: q || undefined,
    category: category || undefined,
    condition: condition || undefined,
    filters: header.raw,
  };
  // Wait for the lists, so the page doesn't load every list's items first.
  const list = useCutStock({ ...query, pageSize: 500, sort }, !lists.isLoading);
  // The open header filter's values come from the list's other filters.
  const colValues = useCutStockColumnValues(header.openCol, query);
  const client = clients.find((c) => c.id === clientId);
  const s = list.data?.summary;

  const saveList = useSaveCdcMasterList();
  const canEditList = can('cutstock:write');
  const listExpired = !!selectedList && listState(selectedList, today) === 'EXPIRED';
  // The date fields save straight to the shown list.
  const saveListDate = (field: 'issueDate' | 'expireDate', value: string) => {
    if (!selectedList || value === (selectedList[field] ?? '')) return;
    saveList.mutate(
      { id: selectedList.id, body: { [field]: value || null } },
      {
        onSuccess: () => toast(`${field === 'issueDate' ? 'Issue' : 'Expire'} date saved.`),
        onError: (e) => toast(e instanceof Error ? e.message : 'The date could not be saved.'),
      },
    );
  };

  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  return (
    <section className="view active" id="view-cutstock">
      <div className="card">
        <div className="card-header-row">
          <h3 style={{ margin: 0 }}>Cut Stock Master List{client ? ` — ${client.name}` : ''}</h3>
          <div className={ui.toolbar}>
            <select
              className={ui.input}
              value={clientId}
              onChange={(e) => setParams({ clientId: e.target.value })}
              aria-label="Client"
            >
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {user?.role === 'ADMIN' && clientId && (
              <button type="button" className="new-shipment-btn" onClick={() => setOpenItem('new')}>
                + Add Item
              </button>
            )}
            <PlansMoreMenu
              exporting={exporting || !clientId}
              onExport={() => {
                setExporting(true);
                downloadFile('/cut-stock/export.xlsx', {
                  clientId,
                  masterListId: selectedList?.id,
                })
                  .catch(() => toast('Export failed. Try again.'))
                  .finally(() => setExporting(false));
              }}
              onImport={can('cutstock:write') && clientId ? () => setImporting(true) : undefined}
              exportHint={`${client?.name ?? 'This client'}'s ${selectedList ? `list ${selectedList.cdcNo ?? ''}` : 'master lists'} · .xlsx`}
              importHint="New or updated CDC master list · .xlsx"
            />
          </div>
        </div>
        {/* The CDC master list shown (picked by its CDC no.) and its dates, then the filters. */}
        <div className="cutstock-list-bar">
          <div className="cutstock-list-fields">
            <label className="cutstock-field">
              <span>CDC No.</span>
              <select
                className={`${ui.input} cutstock-cdc`}
                value={allLists ? ALL : (selectedList?.id ?? '')}
                onChange={(e) => set('list', e.target.value)}
                disabled={!lists.data?.length}
                title="The CDC master list shown"
              >
                {!lists.data?.length && <option value="">No CDC master list</option>}
                {lists.data?.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.cdcNo || 'No CDC no.'}
                    {l.current ? ' · Current' : ''}
                    {listState(l, today) === 'EXPIRED' ? ' · Expired' : ''}
                  </option>
                ))}
                {(lists.data?.length ?? 0) > 1 && <option value={ALL}>All CDC master lists</option>}
              </select>
            </label>
            <label className="cutstock-field">
              <span>Issue Date</span>
              <input
                type="date"
                className={ui.input}
                // Saved when the field is left, not on every keystroke of the year.
                key={`${selectedList?.id}-${selectedList?.issueDate}`}
                defaultValue={selectedList?.issueDate ?? ''}
                max={selectedList?.expireDate ?? undefined}
                disabled={!selectedList || !canEditList}
                onBlur={(e) => saveListDate('issueDate', e.target.value)}
              />
            </label>
            <label className="cutstock-field">
              <span>Expire Date</span>
              <input
                type="date"
                className={ui.input}
                // Saved when the field is left, not on every keystroke of the year.
                key={`${selectedList?.id}-${selectedList?.expireDate}`}
                defaultValue={selectedList?.expireDate ?? ''}
                min={selectedList?.issueDate ?? undefined}
                disabled={!selectedList || !canEditList}
                onBlur={(e) => saveListDate('expireDate', e.target.value)}
                style={
                  listExpired
                    ? {
                        color: 'var(--status-exception-fg)',
                        borderColor: 'var(--status-exception-fg)',
                      }
                    : undefined
                }
                title={listExpired ? 'This CDC master list has expired' : undefined}
              />
            </label>
            {selectedList && (
              <button
                type="button"
                className="filter-btn"
                onClick={() => setEditingList(true)}
                title="CDC no., dates and remark of this list"
              >
                {canEditList ? 'Edit list' : 'List details'}
              </button>
            )}
          </div>
          <div className="cutstock-list-fields">
            <div className="cutstock-field">
              <span>Search</span>
              <SearchBox
                placeholder="Item, declare no…"
                defaultValue={q}
                onChange={(e) => set('q', e.target.value.trim())}
                aria-label="Search items"
              />
            </div>
            <label className="cutstock-field">
              <span>Category</span>
              <select
                className={ui.input}
                value={category}
                onChange={(e) => set('category', e.target.value)}
              >
                <option value="">All Categories</option>
                {CUT_STOCK_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CUT_STOCK_CATEGORY_LABEL[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="cutstock-field">
              <span>Condition</span>
              <select
                className={ui.input}
                value={condition}
                onChange={(e) => set('condition', e.target.value)}
              >
                <option value="">All conditions</option>
                <option value="OK">OK</option>
                <option value="CHECK">CHECK (balance under 50%)</option>
                <option value="OVER">Over-imported (below zero)</option>
              </select>
            </label>
          </div>
        </div>
        <div id="cutstockSummary">
          {s && (
            <StatTiles columns={5}>
              <StatTile label="Items" value={fmtNum(s.items)} />
              <StatTile
                label="To check (under 50%)"
                value={s.checkCount}
                tone={s.checkCount > 0 ? 'warning' : undefined}
                pressed={condition === 'CHECK'}
                onClick={() => set('condition', condition === 'CHECK' ? '' : 'CHECK')}
                tooltip={condition === 'CHECK' ? 'Show all' : 'Show items to check only'}
              />
              <StatTile
                label="Over-imported"
                value={s.overImported}
                tone={s.overImported > 0 ? 'danger' : undefined}
                pressed={condition === 'OVER'}
                onClick={() => set('condition', condition === 'OVER' ? '' : 'OVER')}
                tooltip={condition === 'OVER' ? 'Show all' : 'Show over-imported only'}
              />
              <StatTile label="Licensed value" value={fmtMoney(s.totalValue)} />
              <StatTile label="Imported value" value={fmtMoney(s.importedValue)} />
            </StatTiles>
          )}
        </div>
        <div className="plans-table-scroll cutstock-table-wrap">
          <table className="data-table-clean cutstock-table">
            <thead>
              <tr>
                {COLS.map((c) => (
                  <th key={c.key}>
                    <HeaderFilter
                      label={c.label}
                      kind={c.kind}
                      format={c.format}
                      open={header.openCol === c.key}
                      onOpen={() => header.setOpenCol(c.key)}
                      onClose={header.close}
                      values={header.openCol === c.key ? colValues.data : undefined}
                      loading={colValues.isLoading}
                      selected={header.filters[c.key]}
                      sort={
                        // The default order (by No) doesn't light its column; a picked sort does.
                        !params.has('sort')
                          ? undefined
                          : sort === c.key
                            ? 'asc'
                            : sort === `-${c.key}`
                              ? 'desc'
                              : undefined
                      }
                      onApply={(kept) => header.apply(c.key, kept)}
                      onSort={(d) => set('sort', d === 'asc' ? c.key : `-${c.key}`)}
                    />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <TableState
                cols={COLS.length}
                loading={list.isLoading || (!clientId && lookups.isLoading)}
                error={list.error}
                empty={list.data?.data.length === 0}
                emptyText={
                  q || category || condition || header.active
                    ? 'No items match these filters.'
                    : 'No master list for this client yet. Use “Upload Excel” to load it.'
                }
              />
              {list.data?.data.map((r) => (
                <tr
                  key={r.id}
                  className="plans-row-clickable"
                  tabIndex={0}
                  onClick={() => setOpenItem(r.id)}
                  onKeyDown={(e) => e.key === 'Enter' && setOpenItem(r.id)}
                >
                  <td>{r.lineNo}</td>
                  <td className="val-bold">{r.name}</td>
                  <td>{r.newOrUsed ?? '-'}</td>
                  <td>{r.unit}</td>
                  <td>{fmtNum(r.qty)}</td>
                  <td>{fmtNum(r.unitPrice, 2)}</td>
                  <td>{fmtNum(r.totalPrice, 2)}</td>
                  <td>{fmtNum(r.importedQty)}</td>
                  <td>{fmtNum(r.importedValue, 2)}</td>
                  <td>{fmtNum(r.importedNw, 2)}</td>
                  <td
                    style={{
                      fontWeight: 600,
                      color:
                        Number(r.balance) < 0
                          ? 'var(--status-exception-fg)'
                          : 'var(--text-primary)',
                    }}
                  >
                    {fmtNum(r.balance)}
                  </td>
                  <td>{fmtPct(r.balancePct)}</td>
                  <td style={{ fontWeight: 600, ...COND_STYLE[r.condition] }}>{r.condition}</td>
                  <td>{r.declareRef}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {openItem && clientId && (
        <CutStockItemModal
          itemId={openItem === 'new' ? null : openItem}
          clientId={clientId}
          masterListId={selectedList?.id}
          listLabel={selectedList ? `CDC ${selectedList.cdcNo ?? '(no CDC no.)'}` : undefined}
          onClose={() => setOpenItem(null)}
        />
      )}
      {importing && client && (
        <ImportModal
          clientId={client.id}
          clientName={client.name}
          lists={lists.data ?? []}
          listId={selectedList?.id ?? null}
          onClose={() => setImporting(false)}
          onImported={(id) => set('list', id)}
        />
      )}
      {editingList && selectedList && (
        <MasterListModal
          list={selectedList}
          editable={can('cutstock:write')}
          onClose={() => setEditingList(false)}
          onDeleted={() => set('list', '')}
        />
      )}
    </section>
  );
}
