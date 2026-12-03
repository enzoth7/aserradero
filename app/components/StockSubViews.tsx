import { useEffect, useMemo, useState } from "react";
import { CalendarDays, Download, Search } from "lucide-react";
import { stockStateLabel, type StockDetail, type StockSummaryRow } from "../stock";
import type { StockMovement } from "../treatment";
import { canonicalProductName } from "../classification";
import { LoadingState } from "./ui";

const number = new Intl.NumberFormat("es-UY", { maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat("es-UY", { dateStyle: "short", timeStyle: "short", timeZone: "America/Montevideo" });
const movementNames: Record<string, string> = {
  internal_production: "Producción interna", supplier_receipt: "Recepción de proveedor",
  production_receipt: "Producción confirmada", treatment_out: "Sale a HT", treatment_in: "HT realizado",
  treatment_reversal_out: "Reversión de HT", treatment_reversal_in: "Retorno por reversión",
  dispatch: "Despacho", return: "Devolución", waste: "Merma", adjustment: "Ajuste", reversal: "Reversión",
};
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Montevideo" });

type MovementRow = StockMovement & { productName: string; productCode?: string; clientName?: string; providerName?: string };

function shiftDay(day: string, days: number) {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function csvCell(value: string | number | undefined) {
  const text = value === undefined ? "" : String(value);
  return /[";\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Vista tipo planilla: todos los movimientos del período en una sola tabla, con filtros por columna y descarga. */
function StockMovementsTable({ rows, revision }: { rows: StockSummaryRow[]; revision: number }) {
  const today = dayKey.format(new Date());
  const [from, setFrom] = useState(shiftDay(today, -30));
  const [to, setTo] = useState(today);
  const key = `${from}:${to}:${revision}`;
  const [result, setResult] = useState<{ key: string; movements?: MovementRow[]; error?: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (from) params.set("desde", from);
    if (to) params.set("hasta", to);
    fetch(`/api/stock/movements?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json() as { movements?: MovementRow[]; error?: string };
        if (!response.ok || !payload.movements) throw new Error(payload.error ?? "No se pudieron cargar los movimientos.");
        setResult({ key, movements: payload.movements });
      })
      .catch((caught: unknown) => { if (!controller.signal.aborted) setResult({ key, error: caught instanceof Error ? caught.message : "No se pudieron cargar los movimientos." }); });
    return () => controller.abort();
  }, [from, to, key]);
  const current = result?.key === key ? result : null;
  const requiresTreatment = useMemo(() => new Map(rows.map((row) => [row.product.id, row.product.requiresTreatment])), [rows]);
  const movements = current?.movements ?? [];
  const table = movements.map((movement) => ({
    movement,
    date: dateTime.format(new Date(movement.performedAt)),
    product: canonicalProductName(movement.productName),
    type: movementNames[movement.movementType] ?? movement.movementType,
    state: stockStateLabel(movement.stockState, requiresTreatment.get(movement.productId) ?? true),
    party: movement.clientName ?? movement.providerName ?? "",
    reference: [movement.remittance ? `Remito ${movement.remittance}` : "", movement.sourceReference ?? ""].filter(Boolean).join(" · "),
  }));
  const download = () => {
    const header = ["Fecha", "Producto", "Código", "Movimiento", "Estado", "Cantidad", "Cliente o proveedor", "Referencia", "Responsable", "Observación"];
    const lines = table.map((row) => [row.date, row.product, row.movement.productCode, row.type, row.state, row.movement.quantity, row.party, row.reference, row.movement.responsible, row.movement.note].map(csvCell).join(";"));
    const blob = new Blob([`\uFEFF${[header.join(";"), ...lines].join("\r\n")}`], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `movimientos-stock-${from || "inicio"}-a-${to || today}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return <div className="stock-movements-sheet">
    <div className="stock-movements-sheet-toolbar">
      <label>Desde<input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>Hasta<input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
      <button type="button" className="secondary-button" onClick={download} disabled={!movements.length}><Download size={16} aria-hidden="true" />Descargar planilla</button>
    </div>
    {current?.error ? <p role="alert">{current.error}</p>
      : !current ? <LoadingState label="Cargando movimientos" rows={6} />
      : movements.length ? <div className="stock-movements-sheet-wrap"><table className="stock-movements-sheet-table">
        <thead><tr><th scope="col">Fecha</th><th scope="col">Producto</th><th scope="col">Código</th><th scope="col">Movimiento</th><th scope="col">Estado</th><th scope="col" className="num">Cantidad</th><th scope="col">Cliente o proveedor</th><th scope="col">Referencia</th><th scope="col">Responsable</th><th scope="col">Observación</th></tr></thead>
        <tbody>{table.map((row) => <tr key={row.movement.id}>
          <td><time dateTime={row.movement.performedAt}>{row.date}</time></td>
          <td>{row.product}</td>
          <td>{row.movement.productCode ?? "—"}</td>
          <td>{row.type}</td>
          <td>{row.state}</td>
          <td className={`num ${row.movement.quantity < 0 ? "negative" : "positive"}`}>{row.movement.quantity > 0 ? "+" : ""}{number.format(row.movement.quantity)}</td>
          <td>{row.party || "—"}</td>
          <td>{row.reference || "—"}</td>
          <td>{row.movement.responsible}</td>
          <td>{row.movement.note ?? ""}</td>
        </tr>)}</tbody>
      </table></div>
      : <p className="stock-subview-empty">No hay movimientos en ese período.</p>}
  </div>;
}

function name(row: StockSummaryRow) {
  return canonicalProductName(row.product.stockName ?? [row.product.kind, row.product.measure].filter(Boolean).join(" "));
}

function useProductDetail(productId: string, revision: number) {
  const key = `${productId}:${revision}`;
  const [result, setResult] = useState<{ key: string; detail?: StockDetail; error?: string } | null>(null);
  useEffect(() => {
    if (!productId) return;
    let active = true;
    fetch(`/api/stock/${encodeURIComponent(productId)}`)
      .then(async (response) => {
        const payload = await response.json() as { stock?: StockDetail; error?: string };
        if (!response.ok || !payload.stock) throw new Error(payload.error ?? "No se pudo cargar el producto.");
        return payload.stock;
      })
      .then((stock) => { if (active) setResult({ key, detail: stock }); })
      .catch((caught: unknown) => { if (active) setResult({ key, error: caught instanceof Error ? caught.message : "No se pudo cargar el producto." }); });
    return () => { active = false; };
  }, [productId, key]);
  const current = result?.key === key ? result : null;
  return { detail: current?.detail ?? null, loading: Boolean(productId && !current), error: current?.error ?? "" };
}

function ProductPicker({ rows, query, onQuery, selectedId, onSelect }: { rows: StockSummaryRow[]; query: string; onQuery: (value: string) => void; selectedId: string; onSelect: (id: string) => void }) {
  const visible = useMemo(() => rows.filter((row) => `${name(row)} ${row.product.code ?? ""}`.toLocaleLowerCase("es").includes(query.toLocaleLowerCase("es"))), [rows, query]);
  return <div className="stock-subview-picker">
    <label className="search-field"><Search size={16} aria-hidden="true" /><span className="sr-only">Buscar producto</span><input type="search" value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Buscar producto o código" /></label>
    <div className="stock-subview-product-list" aria-label="Productos de stock">
      {visible.map((row) => <button type="button" key={row.product.id} className={selectedId === row.product.id ? "active" : ""} aria-pressed={selectedId === row.product.id} onClick={() => onSelect(row.product.id)}><span>{name(row)}</span><small>{number.format(row.available)} disponibles</small></button>)}
      {!visible.length && <p>No hay productos para esa búsqueda.</p>}
    </div>
  </div>;
}

export function StockMovementsView({ rows, initialProductId, onEntry, revision }: { rows: StockSummaryRow[]; initialProductId?: string; onEntry: () => void; revision: number }) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(initialProductId ?? "");
  const { detail, loading, error } = useProductDetail(selectedId, revision);
  const row = rows.find((item) => item.product.id === selectedId);
  const [view, setView] = useState<"table" | "product">(initialProductId ? "product" : "table");
  return <section className="stock-subview" aria-labelledby="stock-movements-title">
    <header className="stock-subview-heading"><div><h2 id="stock-movements-title">Movimientos</h2><p>Revisá qué entró y qué salió del stock. Registrá entradas y ajustes desde acá.</p></div><button type="button" className="primary-button" onClick={onEntry}>Registrar entrada</button></header>
    <div className="calendar-view-toggle stock-movements-toggle" role="group" aria-label="Vista de movimientos"><button type="button" className={view === "table" ? "active" : ""} aria-pressed={view === "table"} onClick={() => setView("table")}>Tabla</button><button type="button" className={view === "product" ? "active" : ""} aria-pressed={view === "product"} onClick={() => setView("product")}>Por producto</button></div>
    {view === "table" ? <StockMovementsTable rows={rows} revision={revision} /> : <div className="stock-subview-layout">
      <ProductPicker rows={rows} query={query} onQuery={setQuery} selectedId={selectedId} onSelect={setSelectedId} />
      <div className="stock-subview-detail">
        {!selectedId ? <div className="stock-subview-prompt"><CalendarDays size={24} aria-hidden="true" /><h3>Elegí un producto</h3><p>Vas a ver sus movimientos recientes.</p></div>
        : error ? <p role="alert">{error}</p>
        : loading || !detail ? <LoadingState label="Cargando movimientos" rows={4} />
        : <>
          <div className="stock-subview-detail-header"><div><h3>{row ? name(row) : name(detail.summary)}</h3><p>{number.format(detail.summary.physical)} unidades físicas</p></div></div>
          {detail.movements.length ? <div className="stock-subview-movements">{detail.movements.map((movement) => <article key={movement.id}><span className={movement.quantity < 0 ? "negative" : "positive"}>{movement.quantity > 0 ? "+" : ""}{number.format(movement.quantity)}</span><div><strong>{movementNames[movement.movementType] ?? movement.movementType}</strong><small>{dateTime.format(new Date(movement.performedAt))}, {movement.responsible}</small>{movement.note && <p>{movement.note}</p>}</div></article>)}</div> : <p className="stock-subview-empty">Este producto no tiene movimientos recientes.</p>}
        </>}
      </div>
    </div>}
  </section>;
}
