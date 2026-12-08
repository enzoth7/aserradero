"use client";

import { ArrowDownToLine, ChevronRight, RotateCcw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { AsyncButton, FieldError, LoadingState, ModalShell } from "./components/ui";
import SortHeader, { compareValues, type SortState } from "./components/SortHeader";
import { canonicalProductName, defaultProductLevels, type ProductLevel } from "./classification";
import StockProductPicker from "./components/StockProductPicker";
import { isActiveProvider, type OperationOrder, type Provider } from "./data";
import { useSession } from "./components/SessionGate";
import type { ProductionResource } from "./production-capacity";
import { orderStockReservations, scopeStockInventory, stockPlantColumns, stockPlantField, stockPlantQuantity, stockQuantityBreakdown, stockStateLabel, type StockDetail, type StockInventoryScope, type StockPlantColumn, type StockQuantityField, type StockSummaryRow } from "./stock";

const number = new Intl.NumberFormat("es-UY", { maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat("es-UY", { dateStyle: "short", timeStyle: "short", timeZone: "America/Montevideo" });
const movementCopy: Record<string, string> = { initial_stock: "Stock inicial", internal_production: "Producción interna", supplier_receipt: "Recepción de proveedor", production_receipt: "Producción confirmada", treatment_out: "Sale a HT", treatment_in: "HT realizado", treatment_reversal_out: "Reversión de HT", treatment_reversal_in: "Retorno por reversión", dispatch: "Despacho", return: "Devolución", waste: "Merma", adjustment: "Ajuste", reversal: "Reversión" };

function localDateTimeValue() {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Montevideo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const parts = Object.fromEntries(formatter.formatToParts(new Date()).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function productName(row: StockSummaryRow) { return canonicalProductName(row.product.stockName ?? [row.product.kind, row.product.measure].filter(Boolean).join(" ")); }

type StockPagePayload = { stock: StockSummaryRow[]; providers: Provider[] };
type StockSummaryFilter = StockPlantColumn | "";
type StockSortKey = "name" | "code" | "measure" | StockPlantColumn;

async function requestStockPage(): Promise<StockPagePayload> {
  const [stockResponse, providersResponse] = await Promise.all([fetch("/api/stock/summary?destinos=1"), fetch("/api/providers")]);
  const [stockPayload, providersPayload] = await Promise.all([stockResponse.json() as Promise<{ stock?: StockSummaryRow[]; error?: string }>, providersResponse.json() as Promise<{ providers?: Provider[] }>]);
  if (!stockResponse.ok || !stockPayload.stock) throw new Error(stockPayload.error ?? "No se pudo cargar el stock.");
  let stock = stockPayload.stock;
  const needsOrderHistory = stock.some((row) => !row.inventoryScope && !row.product.clientNames?.length);
  const needsCommitments = stock.some((row) => row.reserved > 0 && row.orderCommitments === undefined);
  const readOrders = (path: string, key: "orders" | "history") => fetch(path)
    .then(async (response) => response.ok ? (await response.json() as Partial<Record<typeof key, OperationOrder[]>>)[key] : undefined)
    .catch(() => undefined);
  const [orders, history] = await Promise.all([
    needsOrderHistory || needsCommitments ? readOrders("/api/orders", "orders") : undefined,
    needsOrderHistory ? readOrders("/api/history", "history") : undefined,
  ]);
  if (needsCommitments && orders) {
    const commitments = orderStockReservations(orders, stock.map((row) => row.product));
    stock = stock.map((row) => row.orderCommitments === undefined ? { ...row, orderCommitments: commitments.get(row.product.id)?.orders ?? [] } : row);
  }
  stock = scopeStockInventory(stock, [...orders ?? [], ...history ?? []]);
  return { stock, providers: providersPayload.providers ?? [] };
}

async function requestStockDetail(productId: string): Promise<StockDetail> {
  const response = await fetch(`/api/stock/${encodeURIComponent(productId)}`);
  const payload = await response.json() as { stock?: StockDetail; error?: string };
  if (!response.ok || !payload.stock) throw new Error(payload.error ?? "No se pudo cargar el detalle.");
  return payload.stock;
}

const entryOrigins = [{ value: "supplier_receipt", label: "Recepción de proveedor" }, { value: "internal_production", label: "Producción interna" }, { value: "return", label: "Devolución" }, { value: "initial_stock", label: "Stock inicial" }] as const;
const providerTypeOrder = ["Aserradero", "Importador", "Transporte"];
const resourceTypeLabels: Array<[ProductionResource["resourceType"], string]> = [["internal_factory", "Fábrica"], ["internal_crew", "Cuadrillas"], ["external_supplier", "Externos"]];

/** Entrada de stock en una sola pantalla: se eligen los productos como en «Producir para stock» y se completan los datos del ingreso. */
export function StockEntryModal({ rows, providers, onClose, onSaved }: { rows: StockSummaryRow[]; providers: Provider[]; onClose: () => void; onSaved: () => void }) {
  const products = useMemo(() => rows.map((row) => row.product).sort((left, right) => (left.code ?? "").localeCompare(right.code ?? "", "es", { numeric: true }) || canonicalProductName(left.stockName ?? "").localeCompare(canonicalProductName(right.stockName ?? ""), "es")), [rows]);
  const [levels, setLevels] = useState<ProductLevel[]>(defaultProductLevels);
  const [picked, setPicked] = useState<string[]>([]);
  const [targets, setTargets] = useState<Record<string, number>>({});
  const [movementType, setMovementType] = useState<(typeof entryOrigins)[number]["value"]>("supplier_receipt");
  const [stockState, setStockState] = useState<"pending_treatment" | "ready">("pending_treatment");
  const [providerId, setProviderId] = useState("");
  const [providerOptions, setProviderOptions] = useState(providers);
  const [resources, setResources] = useState<ProductionResource[]>([]);
  const [resourceId, setResourceId] = useState("");
  const [occurredAt, setOccurredAt] = useState(localDateTimeValue);
  // El responsable es quien inició sesión; el servidor lo vuelve a tomar de la sesión.
  const responsible = useSession().person?.name ?? "";
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void fetch("/api/product-levels").then(async (response) => response.ok ? (await response.json() as { levels?: ProductLevel[] }).levels : undefined)
      .then((next) => { if (active && next?.length) setLevels(next); }).catch(() => undefined);
    // Proveedores al día: incluye los que se agregaron después de abrir Stock.
    void fetch("/api/providers").then(async (response) => response.ok ? (await response.json() as { providers?: Provider[] }).providers : undefined)
      .then((next) => { if (active && next) setProviderOptions(next.filter(isActiveProvider)); }).catch(() => undefined);
    void fetch("/api/capacity/resources").then(async (response) => response.ok ? (await response.json() as { resources?: ProductionResource[] }).resources : undefined)
      .then((next) => { if (active && next) setResources(next.filter((item) => item.active).sort((left, right) => left.displayOrder - right.displayOrder || left.name.localeCompare(right.name, "es"))); }).catch(() => undefined);
    return () => { active = false; };
  }, []);

  const lines = products.filter((product) => picked.includes(product.id));
  const totalUnits = lines.reduce((sum, product) => sum + (targets[product.id] ?? 0), 0);
  const needsProvider = movementType === "supplier_receipt";
  // En producción interna se elige quién la hizo entre los recursos de producción (/recursos).
  const needsResource = movementType === "internal_production";
  const resource = resources.find((item) => String(item.id) === resourceId);
  const resourceGroups = resourceTypeLabels.map(([type, label]) => ({ label, items: resources.filter((item) => item.resourceType === type) })).filter((group) => group.items.length);
  const ready = lines.length > 0 && lines.every((product) => (targets[product.id] ?? 0) > 0) && (!needsProvider || Boolean(providerId)) && (!needsResource || Boolean(resource)) && Boolean(occurredAt);
  const providerGroups = [...new Set([...providerTypeOrder, ...providerOptions.map((provider) => provider.type)])]
    .map((type) => ({ type, items: providerOptions.filter((provider) => provider.type === type).sort((left, right) => left.name.localeCompare(right.name, "es")) }))
    .filter((group) => group.items.length);
  const remove = (id: string) => { setPicked((current) => current.filter((item) => item !== id)); setTargets((current) => { const next = { ...current }; delete next[id]; return next; }); };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true); setError("");
    const saved: string[] = [];
    for (const product of lines) {
      const response = await fetch("/api/stock/movements/receipts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        productId: product.id,
        // Un producto que no lleva HT entra siempre como listo.
        stockState,
        quantity: targets[product.id], movementType, providerId: needsProvider ? providerId : needsResource ? resource?.providerId : undefined,
        occurredAt: new Date(occurredAt).toISOString(), responsible: responsible || "Sin usuario", note: needsResource && resource ? [`Producido por ${resource.name}`, note.trim()].filter(Boolean).join(". ") : note,
      }) }).catch(() => null);
      const payload = response ? await response.json().catch(() => ({})) as { error?: string } : {};
      if (!response?.ok) {
        // Lo ya registrado sale de la lista para que reintentar no lo duplique.
        saved.forEach(remove);
        setSaving(false);
        const message = payload.error ?? "No se pudo registrar la entrada.";
        return setError(saved.length ? `Se registraron ${saved.length} de ${lines.length} productos. Falló ${canonicalProductName(product.stockName ?? product.id)}: ${message}` : message);
      }
      saved.push(product.id);
    }
    setSaving(false);
    onSaved();
  };

  const description = lines.length ? `${lines.length} ${lines.length === 1 ? "producto" : "productos"} · ${number.format(totalUnits)} unidades · se suman al stock` : "Suma unidades al stock; cada movimiento queda registrado y no se edita.";
  return <ModalShell title="Registrar entrada de stock" description={description} className="plan-wizard-modal stock-entry-modal" onClose={onClose} dirty={totalUnits > 0 && !saving}>
    <form onSubmit={submit}>
      <div className="wizard-layout single">
        <div className="wizard-main stock-entry-main">
          <StockProductPicker products={products} levels={levels} picked={picked} targets={targets} onAdd={(product) => setPicked((current) => current.includes(product.id) ? current : [...current, product.id])} onRemove={remove} onTarget={(id, quantity) => setTargets((current) => ({ ...current, [id]: quantity }))} title="¿Qué productos entran?" quantityLabel="Cantidad" idPrefix="stock-entry" />
          <section className="wizard-section" aria-labelledby="stock-entry-data-title">
            <header><div><h3 id="stock-entry-data-title">Datos de la entrada</h3></div></header>
            <div className="stock-action-form">
              <label>Origen<select value={movementType} onChange={(event) => setMovementType(event.target.value as typeof movementType)}>{entryOrigins.map((origin) => <option key={origin.value} value={origin.value}>{origin.label}</option>)}</select></label>
              <label>Estado<select value={stockState} onChange={(event) => setStockState(event.target.value as typeof stockState)}><option value="pending_treatment">Sin HT</option><option value="ready">Con HT</option></select></label>
              {needsResource && <label>Producido por<select value={resourceId} required onChange={(event) => setResourceId(event.target.value)}><option value="" disabled>Seleccionar</option>{resourceGroups.map((group) => <optgroup key={group.label} label={group.label}>{group.items.map((item) => <option key={item.id} value={String(item.id)}>{item.name}</option>)}</optgroup>)}</select></label>}
              {needsProvider && <label>Proveedor<select value={providerId} required onChange={(event) => setProviderId(event.target.value)}><option value="" disabled>Seleccionar</option>{providerGroups.map((group) => <optgroup key={group.type} label={group.type}>{group.items.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</optgroup>)}</select></label>}
              <label>Momento<input type="datetime-local" value={occurredAt} required onChange={(event) => setOccurredAt(event.target.value)} /></label>
              <label>Responsable<input value={responsible || "Sin usuario"} readOnly aria-readonly="true" className="stock-entry-responsible" title="Es el usuario que inició sesión" /></label>
              <label className="field-wide">Observación<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
            </div>
            <FieldError id="stock-entry-error">{error}</FieldError>
          </section>
        </div>
      </div>
      <div className="modal-actions wizard-actions">
        <button type="button" className="secondary-button" onClick={onClose}>Cancelar</button>
        <AsyncButton type="submit" className="primary-button" loading={saving} disabled={!ready}>Registrar entrada</AsyncButton>
      </div>
    </form>
  </ModalShell>;
}

function StockDetailModal({ row, onClose, onChanged }: { row: StockSummaryRow; onClose: () => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<StockDetail | null>(null);
  const [error, setError] = useState("");
  const [reversing, setReversing] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError("");
    try {
      setDetail(await requestStockDetail(row.product.id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "No se pudo cargar el detalle.");
    }
  }, [row.product.id]);
  useEffect(() => {
    let active = true;
    void requestStockDetail(row.product.id)
      .then((stock) => { if (active) setDetail(stock); })
      .catch((caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : "No se pudo cargar el detalle."); });
    return () => { active = false; };
  }, [row.product.id]);
  const reverse = async (movementId: number | string) => {
    const responsible = window.prompt("Responsable de la reversión");
    if (!responsible) return;
    const reason = window.prompt("Motivo obligatorio");
    if (!reason) return;
    setReversing(String(movementId));
    const response = await fetch(`/api/stock/movements/${movementId}/reverse`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ occurredAt: new Date().toISOString(), responsible, reason }),
    });
    const payload = await response.json() as { error?: string };
    setReversing(null);
    if (!response.ok) return setError(payload.error ?? "No se pudo revertir.");
    await load();
    onChanged();
  };
  return (
    <ModalShell title={productName(row)} description={`Código ${row.product.code ?? "—"}`} onClose={onClose} className="stock-detail-modal">
      {error && <p className="field-error" role="alert">{error}</p>}
      {!detail ? <LoadingState label="Cargando detalle de stock" rows={6} /> : <>
        <section className="stock-detail-balance" aria-label="Saldos del producto">
          {stockPlantColumns.map(({ column, label }) => <div key={column}><small>{label}</small><strong>{number.format(stockPlantQuantity(detail.summary, column))}</strong></div>)}
        </section>

        <div className="stock-detail-sections">
          <details className="stock-detail-section">
            <summary><span><strong>Movimientos</strong><small>{detail.movements.length} movimientos recientes</small></span><ChevronRight size={18} aria-hidden="true" /></summary>
            <div className="stock-detail-section-body stock-movement-list">
              {detail.movements.map((movement) => <article key={movement.id}><i className={movement.quantity > 0 ? "positive" : "negative"}>{movement.quantity > 0 ? "+" : "−"}</i><div><strong>{movementCopy[movement.movementType] ?? movement.movementType}</strong><small>{stockStateLabel(movement.stockState)}, {dateTime.format(new Date(movement.performedAt))}</small><span>{movement.responsible}{movement.remittance ? `, Remito ${movement.remittance}` : ""}</span>{movement.note && <p>{movement.note}</p>}</div><b>{movement.quantity > 0 ? "+" : ""}{number.format(movement.quantity)}</b>{["initial_stock", "internal_production", "supplier_receipt", "return", "waste", "adjustment"].includes(movement.movementType) && !movement.correctionOfMovementId && <button type="button" title="Revertir movimiento" aria-label={`Revertir movimiento ${movement.id}`} disabled={reversing === String(movement.id)} onClick={() => void reverse(movement.id)}><RotateCcw size={14} /></button>}</article>)}
            </div>
          </details>
        </div>
      </>}
    </ModalShell>
  );
}

function StockDestinationModal({ row, field, label, onClose }: { row: StockSummaryRow; field: StockQuantityField; label: string; onClose: () => void }) {
  const { entries, unassigned, unidentified, exceedsBalance } = stockQuantityBreakdown(row, field);
  return <ModalShell title={`${label} · ${number.format(row[field])} u.`} description={productName(row)} onClose={onClose} className="stock-destination-modal">
    {exceedsBalance && <p className="stock-destination-note">Hay compromisos registrados que superan el saldo reservado en stock.</p>}
    {entries.length > 0 || unassigned > 0 || unidentified > 0 ? <ul className="stock-destination-list" aria-label="Destino de las unidades">
      {entries.map((entry) => <li key={entry.orderId}>
        <div><strong>{entry.client}</strong><small>{entry.reference}</small>
          {field === "reserved" && entry.pending > 0 && entry.ready > 0 && <small>{number.format(entry.pending)} u. pendientes de HT · {number.format(entry.ready)} u. listas</small>}
        </div>
        <span>{number.format(entry.pending + entry.ready)} u.</span>
      </li>)}
      {unidentified > 0 && <li><strong>{row.orderCommitments === undefined ? "Detalle de la reserva no disponible" : "Reserva sin cliente identificado"}</strong><span>{number.format(unidentified)} u.</span></li>}
      {unassigned > 0 && <li><strong>Sin cliente asignado</strong><span>{number.format(unassigned)} u.</span></li>}
    </ul> : <p className="stock-empty-copy">No hay unidades en este estado.</p>}
  </ModalShell>;
}

export default function StockView({ scope, focusProductId }: { scope: StockInventoryScope | "clients"; focusProductId?: string }) {
  const [payload, setPayload] = useState<StockPagePayload>({ stock: [], providers: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setPayload(await requestStockPage()); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo cargar el stock."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    let active = true;
    void requestStockPage()
      .then((next) => { if (active) setPayload(next); })
      .catch((caught: unknown) => { if (active) setError(caught instanceof Error ? caught.message : "No se pudo cargar el stock."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const rows = useMemo(() => payload.stock.filter((row) => row.inventoryScope === scope), [payload.stock, scope]);
  if (scope === "clients") return <StockByClient rows={payload.stock} loading={loading} error={error} />;
  const title = scope === "pamer" ? "Stock Pamer" : "Stock general";
  return <StockInventory key={scope} title={title} rows={rows} providers={payload.providers} loading={loading} error={error} onChanged={load} focusProductId={focusProductId} />;
}

type ClientStockRow = { key: string; client: string; product: string; code?: string; references: string[]; withoutHT: number; withHT: number; total: number };

/** Cuánto stock (sin HT y con HT) está reservado para cada cliente por sus pedidos abiertos. */
function StockByClient({ rows, loading, error }: { rows: StockSummaryRow[]; loading: boolean; error: string }) {
  const table = useMemo(() => {
    const grouped = new Map<string, ClientStockRow>();
    for (const row of rows) for (const entry of row.orderCommitments ?? []) {
      const withHT = entry.ready;
      const withoutHT = entry.pending;
      if (withHT + withoutHT <= 0) continue;
      const key = `${entry.client}|${row.product.id}`;
      const current = grouped.get(key) ?? { key, client: entry.client, product: productName(row), code: row.product.code, references: [], withoutHT: 0, withHT: 0, total: 0 };
      current.withoutHT += withoutHT; current.withHT += withHT; current.total += withoutHT + withHT;
      if (!current.references.includes(entry.reference)) current.references.push(entry.reference);
      grouped.set(key, current);
    }
    return [...grouped.values()].sort((a, b) => a.client.localeCompare(b.client, "es") || a.product.localeCompare(b.product, "es"));
  }, [rows]);
  const visible = table;
  const sum = (column: "withoutHT" | "withHT" | "total") => visible.reduce((total, row) => total + row[column], 0);
  return <section className="stock-page" aria-labelledby="stock-clients-title">
    <div className="module-surface stock-header"><div><h2 id="stock-clients-title">Stock clientes</h2></div></div>
    {error && <p className="capacity-error" role="alert">{error}</p>}
    <section className="stock-kpis" aria-label="Totales reservados">
      <div className="stock-kpi-withoutHT"><strong>{number.format(sum("withoutHT"))}</strong><small>Sin HT</small></div>
      <div className="stock-kpi-withHT"><strong>{number.format(sum("withHT"))}</strong><small>Con HT</small></div>
      <div className="stock-kpi-total"><strong>{number.format(sum("total"))}</strong><small>Total reservado</small></div>
    </section>
    <section className="module-surface stock-table-surface">
      {loading && !rows.length ? <LoadingState label="Cargando stock de clientes" rows={8} /> : visible.length ? <div className="stock-table-wrap">
        <table className="stock-table stock-clients-table">
          <thead><tr><th scope="col">Cliente</th><th scope="col">Código</th><th scope="col">Artículo</th><th scope="col">Pedidos</th><th scope="col" className="num">Sin HT</th><th scope="col" className="num">Con HT</th><th scope="col" className="num">Total</th></tr></thead>
          <tbody>{visible.map((row) => <tr key={row.key}>
            <td><strong>{row.client}</strong></td>
            <td>{row.code ?? "—"}</td>
            <td>{row.product}</td>
            <td>{row.references.join(", ")}</td>
            <td className="stock-quantity">{number.format(row.withoutHT)}</td>
            <td className="stock-quantity">{number.format(row.withHT)}</td>
            <td className="stock-quantity has-stock">{number.format(row.total)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="stock-empty-copy">Ningún cliente tiene stock reservado.</p>}
    </section>
  </section>;
}

function StockInventory({ title, rows, providers, loading, error, onChanged, focusProductId }: { title: string; rows: StockSummaryRow[]; providers: Provider[]; loading: boolean; error: string; onChanged: () => Promise<void>; focusProductId?: string }) {
  const [query, setQuery] = useState("");
  const [summaryFilter, setSummaryFilter] = useState<StockSummaryFilter>("");
  const [sort, setSort] = useState<SortState<StockSortKey>>(null);
  const [selectedId, setSelectedId] = useState<string | null>(focusProductId ?? null);
  const [seenFocus, setSeenFocus] = useState(focusProductId);
  if (seenFocus !== focusProductId) { setSeenFocus(focusProductId); if (focusProductId) setSelectedId(focusProductId); }
  const [destination, setDestination] = useState<{ productId: string; field: StockQuantityField; label: string } | null>(null);
  const plant = (row: StockSummaryRow, column: StockPlantColumn) => stockPlantQuantity(row, column);
  const [entry, setEntry] = useState(false);
  const selected = rows.find((row) => row.product.id === selectedId);
  const destinationRow = rows.find((row) => row.product.id === destination?.productId);
  const visible = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase("es");
    return rows.filter((row) => (!summaryFilter || stockPlantQuantity(row, summaryFilter) > 0) && (!normalized || [productName(row), row.product.measure, row.product.code].some((value) => value?.toLocaleLowerCase("es").includes(normalized))))
      .sort((a, b) => {
        if (!sort) return productName(a).localeCompare(productName(b), "es");
        const value = (row: StockSummaryRow) => sort.key === "name" ? productName(row) : sort.key === "code" ? row.product.code : sort.key === "measure" ? row.product.measure : stockPlantQuantity(row, sort.key);
        return compareValues(value(a), value(b), sort.direction) || productName(a).localeCompare(productName(b), "es");
      });
  }, [query, rows, summaryFilter, sort]);
  const changed = () => { setEntry(false); void onChanged(); };
  return <section className="stock-page" aria-labelledby="stock-title">
    <div className="module-surface stock-header">
      <div><h2 id="stock-title">{title}</h2></div>
      <div><button type="button" className="primary-button" onClick={() => setEntry(true)}><ArrowDownToLine size={16} />Registrar entrada</button></div>
    </div>
    {error && <p className="capacity-error" role="alert">{error}</p>}
    <section className="stock-kpis" aria-label="Filtros rápidos de stock">
      {stockPlantColumns.map(({ column, label }) => <button key={column} type="button" className={`stock-kpi-${column}`} data-kpi={column} aria-pressed={summaryFilter === column} onClick={() => setSummaryFilter((current) => current === column ? "" : column)}>
        <strong>{number.format(rows.reduce((sum, row) => sum + plant(row, column), 0))}</strong>
        <small>{label}</small>
      </button>)}
    </section>
    <section className="module-surface stock-table-surface">
      <div className="stock-toolbar">
        <label className="search-field"><Search size={16} /><span className="sr-only">Buscar producto</span><input type="search" placeholder="Buscar artículo, medida o código" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <small>{visible.length} artículos</small>
      </div>
      {loading && !rows.length ? <LoadingState label="Cargando stock" rows={8} /> : <div className="stock-table-wrap">
        <table className="stock-table" data-column-filters="off">
          <thead><tr>
            {([["code", "Código", false], ["name", "Artículo", false], ["measure", "Medida", false]] as const).map(([key, label, numeric]) => <th key={key} scope="col" className={key === "code" ? "stock-code-col" : undefined} aria-sort={sort?.key === key ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}><SortHeader label={label} sortKey={key} sort={sort} onSort={setSort} numeric={numeric} /></th>)}
            {stockPlantColumns.map(({ column, label }) => <th key={column} scope="col" aria-sort={sort?.key === column ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}><SortHeader label={label} sortKey={column} sort={sort} onSort={setSort} numeric /></th>)}
            <th scope="col">Acciones</th>
          </tr></thead>
          <tbody>{visible.map((row) => <tr key={row.product.id}>
            <td>{row.product.code ?? "—"}</td>
            <td className="stock-name-cell"><button type="button" onClick={() => setSelectedId(row.product.id)}><strong>{productName(row)}</strong></button></td>
            <td>{row.product.measure ?? "Sin medida"}</td>
            {stockPlantColumns.map(({ column, label }) => <td key={column} className={plant(row, column) > 0 ? "stock-quantity has-stock" : "stock-quantity"}>
              <button type="button" className="stock-quantity-link" aria-label={`${label}: ${number.format(plant(row, column))} unidades de ${productName(row)}. Ver a qué cliente está reservado`} onClick={() => setDestination({ productId: row.product.id, field: stockPlantField(row, column), label })}>{number.format(plant(row, column))}</button>
            </td>)}
            <td className="stock-row-actions" />
          </tr>)}</tbody>
        </table>
        {!visible.length && <p className="stock-empty-copy">No hay artículos para esos filtros.</p>}
      </div>}
    </section>
    {selected && <StockDetailModal row={selected} onClose={() => setSelectedId(null)} onChanged={changed} />}
    {destination && destinationRow && <StockDestinationModal row={destinationRow} field={destination.field} label={destination.label} onClose={() => setDestination(null)} />}
    {entry && <StockEntryModal rows={rows} providers={providers} onClose={() => setEntry(false)} onSaved={changed} />}
  </section>;
}
