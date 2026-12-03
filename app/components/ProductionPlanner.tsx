"use client";

import { AlertTriangle, CalendarClock, CalendarRange, Check, CheckCircle2, Factory, Info, Plus, Search, Users, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import type { CapacitySnapshot } from "../capacity";
import { getOrderPlannedDate, getOrderRequestedDate, lineFromStock, type OperationOrder, type OrderLine, type Product } from "../data";
import type { ProductLevel } from "../classification";
import { productLabel } from "../master-data";
import { STOCK_PRODUCTION_ORDER_ID, type ProductionAssignmentSummary, type ProductionCapacityRule, type ProductionResource } from "../production-capacity";
import { canProduceProductKind } from "../production-resource-applicability";
import { AsyncButton, EmptyState, FieldError, LoadingState, ModalShell, WeekNavigator } from "./ui";

const number = new Intl.NumberFormat("es-UY");

function dateKey(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
function parseDate(key: string) { return new Date(`${key}T12:00:00`); }
function startOfWeek(date: Date) { const value = new Date(date.getFullYear(), date.getMonth(), date.getDate()); value.setDate(value.getDate() - (value.getDay() + 6) % 7); return value; }
function weekDays(start: Date, count = 7) { return Array.from({ length: count }, (_, index) => { const date = new Date(start); date.setDate(start.getDate() + index); return dateKey(date); }); }
function formatRange(days: string[]) { return `${shortDate(days[0])} – ${shortDate(days.at(-1)!)}`; }
function shortDate(key: string) { return new Intl.DateTimeFormat("es-UY", { day: "numeric", month: "short" }).format(parseDate(key)); }
function weekdayLabel(key: string) { const label = new Intl.DateTimeFormat("es-UY", { weekday: "short" }).format(parseDate(key)).replace(".", ""); return label.charAt(0).toLocaleUpperCase("es") + label.slice(1); }
function sameId(left: number | string | undefined, right: number | string | undefined) { return left !== undefined && right !== undefined && String(left) === String(right); }
function resourceKind(resource: ProductionResource) { return resource.resourceType === "internal_factory" ? "Fábrica" : resource.resourceType === "internal_crew" ? "Cuadrilla" : "Externo"; }

function assignmentResult(assignment: ProductionAssignmentSummary) {
  if (assignment.status !== "completed") return null;
  if ((assignment.actualQuantity ?? 0) === 0) return { state: "not-produced", label: "No se produjo" };
  if (assignment.resultDestination === "stock") return { state: "stock", label: "Stock general" };
  return { state: "client", label: "Para el cliente" };
}

export function productionRangeLabel(order: OperationOrder) {
  if (order.productionDefined === false || !order.productionDate) return "Sin definir";
  const end = order.productionEndDate ?? order.productionDate;
  return end === order.productionDate ? shortDate(order.productionDate) : `${shortDate(order.productionDate)} → ${shortDate(end)}`;
}

function plannedOrderProgress(order: OperationOrder) {
  return order.lines.reduce((progress, line) => {
    const produced = (line.productionAllocations ?? []).reduce((sum, allocation) => sum + (allocation.status === "completed" ? Math.max(allocation.actualQuantity ?? 0, 0) : 0), 0);
    const scheduled = (line.productionAllocations ?? []).reduce((sum, allocation) => sum + (allocation.status === "draft" || allocation.status === "confirmed" ? allocation.plannedQuantity : 0), 0);
    const toProduce = Math.max(line.quantity - lineFromStock(line), 0);
    progress.produced += produced;
    progress.pending += Math.max(toProduce - produced, 0);
    progress.toSchedule += Math.max(toProduce - produced - scheduled, 0);
    return progress;
  }, { produced: 0, pending: 0, toSchedule: 0 });
}

function useCapacity(from: string, to: string, refreshKey = 0) {
  const [capacity, setCapacity] = useState<CapacitySnapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await fetch(`/api/capacity?from=${from}&to=${to}`);
      const body = await response.json() as { capacity?: CapacitySnapshot; error?: string };
      if (!response.ok || !body.capacity) throw new Error(body.error ?? "No se pudo cargar la capacidad.");
      setCapacity(body.capacity);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo cargar la capacidad."); }
    finally { setLoading(false); }
  }, [from, to]);
  useEffect(() => { const timer = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(timer); }, [load, refreshKey]);
  return { capacity, error, loading, load };
}

/** Texto sin mayúsculas ni tildes, con las medidas también juntas («120 x 100» → «120x100»). */
const plainText = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es");
function searchText(values: Array<string | number | undefined | null>) {
  const text = plainText(values.filter((value) => value !== undefined && value !== null && value !== "").join(" "));
  return `${text} ${text.replace(/\s*x\s*/g, "x")}`;
}
/** Formas en que se escribe o se dicta cada tipo de producto. */
const wordAliases: Record<string, string> = { palet: "pallet", palets: "pallet", palette: "pallet", palettes: "pallet", paleta: "pallet", paletas: "pallet", pallets: "pallet", bines: "bin", bins: "bin", parrillas: "parrilla" };
const searchWords = (query: string) => plainText(query).replace(/[·,;/]+/g, " ").split(/\s+/).filter(Boolean).map((word) => wordAliases[word] ?? word);
/** Cada palabra tiene que aparecer en el producto, en cualquier orden. Tolera plurales y «palette». */
const matchesWords = (text: string, words: string[]) => words.every((word) => text.includes(word) || [word.replace(/es$/, ""), word.replace(/s$/, ""), word.replace(/e$/, "")].some((stem) => stem.length >= 3 && stem !== word && text.includes(stem)));

type CellLoad = { status: "free" | "ok" | "stretched" | "over" | "missing"; percent?: number; normal?: number; maximum?: number; committed: number };

/** Regla vigente del recurso: por producto del cliente o, sin cliente (producción para stock), por producto. */
function ruleFor(rules: ProductionCapacityRule[], resourceId: number | string, clientProductId: number | string | undefined, date: string, productId?: string) {
  if (!clientProductId && !productId) return undefined;
  return rules
    .filter((rule) => sameId(rule.resourceId, resourceId) && (clientProductId ? sameId(rule.clientProductId, clientProductId) : rule.productId === productId) && rule.validFrom <= date && (!rule.validTo || rule.validTo >= date))
    .sort((left, right) => right.normalUnitsPerDay - left.normalUnitsPerDay)[0];
}

/** Carga de un recurso en un día: lo ya comprometido por otros pedidos más lo que se está planificando. */
function cellLoad(capacity: CapacitySnapshot, resource: ProductionResource, date: string, excludeOrderId: string | undefined, planned: Array<{ clientProductId?: number | string; productId?: string; quantity: number }>): CellLoad {
  const day = capacity.production.days.find((item) => item.date === date);
  const entry = day?.resources.find((item) => sameId(item.resource.id, resource.id));
  const others = (entry?.assignments ?? []).filter((assignment) => assignment.orderId !== excludeOrderId);
  let normalLoad = 0; let maximumLoad = 0; let missing = false;
  for (const assignment of others) {
    if (!assignment.normalUnitsPerDay || !assignment.maximumUnitsPerDay) { missing = true; continue; }
    normalLoad += (assignment.actualQuantity ?? assignment.plannedQuantity) / assignment.normalUnitsPerDay;
    maximumLoad += (assignment.actualQuantity ?? assignment.plannedQuantity) / assignment.maximumUnitsPerDay;
  }
  let normalReference: number | undefined; let maximumReference: number | undefined;
  for (const item of planned) {
    if (item.quantity <= 0) continue;
    const rule = ruleFor(capacity.production.rules, resource.id, item.clientProductId, date, item.productId);
    if (!rule) { missing = true; continue; }
    normalReference ??= rule.normalUnitsPerDay; maximumReference ??= rule.maximumUnitsPerDay;
    normalLoad += item.quantity / rule.normalUnitsPerDay;
    maximumLoad += item.quantity / rule.maximumUnitsPerDay;
  }
  const committed = others.reduce((sum, assignment) => sum + (assignment.actualQuantity ?? assignment.plannedQuantity), 0) + planned.reduce((sum, item) => sum + Math.max(item.quantity, 0), 0);
  if (missing) return { status: "missing", committed };
  if (committed === 0) return { status: "free", committed, normal: normalReference, maximum: maximumReference, percent: 0 };
  const percent = Math.round(normalLoad * 100);
  return { status: maximumLoad > 1.0000001 ? "over" : normalLoad > 1.0000001 ? "stretched" : "ok", percent, committed, normal: normalReference, maximum: maximumReference };
}

const loadCopy: Record<CellLoad["status"], string> = { free: "Libre", ok: "Dentro del límite", stretched: "Sobre lo normal", over: "Límite superado", missing: "Sin regla de capacidad" };

/** Color de la celda según cuánto del día ya está ocupado (pedidos, stock y lo que se está cargando). */
type LoadTone = "free" | "used" | "high" | "full" | "over" | "missing";
function loadTone(load: CellLoad): LoadTone {
  if (load.status === "missing" || load.status === "over") return load.status;
  if (load.status === "stretched") return "full";
  const percent = load.percent ?? 0;
  if (percent <= 0) return "free";
  if (percent >= 100) return "full";
  return percent >= 80 ? "high" : "used";
}
const toneCopy: Record<LoadTone, string> = { free: "Libre", used: "En uso", high: "Casi completo", full: "Completo o sobre lo normal", over: "Límite superado", missing: "Sin regla de capacidad" };
const ParallelLegend = () => <ul className="parallel-legend">{(["free", "used", "high", "full", "over", "missing"] as const).map((tone) => <li key={tone} className={`tone-${tone}`}>{tone === "high" ? "Casi completo (80 % o más)" : toneCopy[tone]}</li>)}</ul>;

function boardQuantityLabel(assignment: ProductionAssignmentSummary, quantity = assignment.plannedQuantity) {
  return `${number.format(quantity)}\u00a0u. | ${assignment.client}`;
}

export function setBoardDragImage(event: DragEvent<HTMLButtonElement>, productName: string, quantityLabel: string) {
  const image = document.createElement("div");
  image.className = "board-drag-image";
  const product = document.createElement("strong");
  product.textContent = productName;
  const quantity = document.createElement("small");
  quantity.textContent = quantityLabel;
  image.append(product, quantity);
  const origin = event.currentTarget.getBoundingClientRect();
  image.style.left = `${origin.left}px`;
  image.style.top = `${origin.top}px`;
  document.body.append(image);
  event.dataTransfer.setDragImage(image, 24, 20);
  window.requestAnimationFrame(() => image.remove());
}

/** Calendario interno: columnas = días, filas = quién produce. */
export function ProductionBoard({ capacity, days, products, highlightOrderId, onSelectAssignment, onMoveAssignment }: { capacity: CapacitySnapshot; days: string[]; products: Product[]; highlightOrderId?: string; onSelectAssignment?: (assignment: ProductionAssignmentSummary, resource: ProductionResource, day: string) => void; onMoveAssignment?: (id: number | string, day: string) => Promise<void> }) {
  const resources = capacity.production.resources.filter((resource) => resource.active);
  const productsById = useMemo(() => new Map(products.map((product) => [product.id, product])), [products]);
  const fullProductName = (assignment: ProductionAssignmentSummary) => {
    const product = assignment.productId === undefined ? undefined : productsById.get(assignment.productId);
    return product ? productLabel(product) : assignment.productName;
  };
  const today = dateKey(new Date());
  const lastDrag = useRef(0);
  const dropInProgress = useRef(false);
  const [dragging, setDragging] = useState<{ assignment: ProductionAssignmentSummary; resourceId: string; fromDay: string } | null>(null);
  const [target, setTarget] = useState<{ resourceId: string; day: string } | null>(null);
  const [savingDrop, setSavingDrop] = useState(false);
  const dayTotals = days.map((day) => ({ day, total: capacity.production.days.find((item) => item.date === day)?.resources.reduce((sum, resource) => sum + resource.assignments.reduce((quantity, assignment) => quantity + assignment.plannedQuantity, 0), 0) ?? 0 }));
  const producedDayTotals = days.map((day) => ({ day, total: capacity.production.days.find((item) => item.date === day)?.producedQuantity ?? 0 }));
  const normalDayTotals = days.map((day) => {
    const resourceDays = capacity.production.days.find((item) => item.date === day)?.resources ?? [];
    const missing = resourceDays.filter((entry) => entry.assignments.length > 0 && entry.normalLoad === undefined).length;
    const used = resourceDays.reduce((sum, entry) => sum + (entry.normalLoad ?? 0), 0);
    return { day, missing, used, available: resources.length, percent: missing || !resources.length ? undefined : Math.round(used / resources.length * 100) };
  });
  return <div className="production-board-wrap"><table className="production-board" data-column-filters="off">
    <thead><tr><th scope="col" className="production-board-corner">Quién produce</th>{days.map((day) => <th scope="col" key={day} className={`${day === today ? "today" : ""} ${target?.day === day ? "board-day-target" : ""}`}><span>{weekdayLabel(day)}</span><strong>{parseDate(day).getDate()}</strong></th>)}</tr></thead>
    <tbody>{resources.map((resource) => <tr key={resource.id}>
      <th scope="row"><strong>{resource.name}</strong><small>{resourceKind(resource)}</small></th>
      {days.map((day) => {
        const entry = capacity.production.days.find((item) => item.date === day)?.resources.find((item) => sameId(item.resource.id, resource.id));
        const assignments = entry?.assignments ?? [];
        const resultsComplete = assignments.length > 0 && assignments.every((assignment) => assignment.status === "completed");
        const percent = entry?.normalLoad === undefined ? undefined : entry.normalLoad > 1 ? Math.max(101, Math.round(entry.normalLoad * 100)) : Math.round(entry.normalLoad * 100);
        const tone = !assignments.length ? "free" : entry?.status === "overloaded" ? "over" : entry?.status === "stretched" ? "stretched" : entry?.status === "missing_rule" ? "missing" : "ok";
        const utilization = percent === undefined ? "missing" : percent > 100 ? "over" : percent === 100 ? "full" : "normal";
        const utilizationStyle = percent === undefined ? undefined : { "--load-hue": String(Math.round(140 * (1 - Math.min(percent, 100) / 100))) } as CSSProperties;
        const resourceId = String(resource.id);
        const isTarget = target?.resourceId === resourceId && target.day === day;
        return <td key={day} data-day={day} data-column-label={`${weekdayLabel(day)} ${parseDate(day).getDate()}`} data-load-percent={resultsComplete ? undefined : percent} data-load-state={resultsComplete ? "completed" : utilization} style={resultsComplete ? undefined : utilizationStyle} className={`load-${tone} board-utilization board-utilization-${utilization} ${resultsComplete ? "board-results-complete" : ""} ${day === today ? "today" : ""} ${isTarget ? "board-drop-target" : ""}`} onDragOver={(event) => {
          if (!dragging || dragging.resourceId !== resourceId || dragging.fromDay === day || !onMoveAssignment) return;
          event.preventDefault(); event.dataTransfer.dropEffect = "move";
          if (!isTarget) setTarget({ resourceId, day });
        }} onDrop={(event) => {
          event.preventDefault();
          const id = event.dataTransfer.getData("text/plain");
          if (!dragging || !onMoveAssignment || dragging.resourceId !== resourceId || dragging.fromDay === day || String(dragging.assignment.id) !== id) { setDragging(null); setTarget(null); return; }
          dropInProgress.current = true;
          setSavingDrop(true);
          setTarget({ resourceId, day });
          void onMoveAssignment(id, day).finally(() => { dropInProgress.current = false; setSavingDrop(false); setDragging(null); setTarget(null); });
        }}>
          {assignments.map((assignment) => {
            const result = assignmentResult(assignment);
            const shownQuantity = assignment.status === "completed" ? assignment.actualQuantity ?? 0 : assignment.plannedQuantity;
            const productName = fullProductName(assignment);
            const quantityLabel = boardQuantityLabel(assignment, shownQuantity);
            return <button type="button" key={assignment.id} data-allocation-id={assignment.id} data-result-state={result?.state} draggable={Boolean(onMoveAssignment && (assignment.status === "draft" || assignment.status === "confirmed"))} className={`board-chip ${assignment.orderId === highlightOrderId ? "highlight" : ""} ${assignment.status} ${result ? `board-chip-result-${result.state}` : ""} ${dragging && String(dragging.assignment.id) === String(assignment.id) ? "board-chip-dragging" : ""}`} onDragStart={(event) => { lastDrag.current = Date.now(); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", String(assignment.id)); setBoardDragImage(event, productName, quantityLabel); setDragging({ assignment, resourceId, fromDay: day }); setTarget(null); }} onDragEnd={() => { lastDrag.current = Date.now(); if (!dropInProgress.current) { setDragging(null); setTarget(null); } }} onClick={() => { if (Date.now() - lastDrag.current > 500) onSelectAssignment?.(assignment, resource, day); }} aria-label={`${productName}, ${number.format(shownQuantity)} unidades, ${assignment.client}. ${result ? `${result.label}. ` : ""}Abrir detalle`} title="Abrir detalle del producto"><strong>{productName}</strong><span>{quantityLabel}</span>{result && <small className="board-chip-outcome">{result.label}</small>}</button>;
          })}
          {isTarget && dragging && <div className="board-chip-preview" aria-hidden="true"><strong>{fullProductName(dragging.assignment)}</strong><span>{boardQuantityLabel(dragging.assignment)}</span>{savingDrop && <small>Guardando…</small>}</div>}
          {!resultsComplete && <span className="board-load" aria-label={percent === undefined ? loadCopy.missing : `${percent}% de la capacidad normal`}>{percent === undefined ? "Sin regla" : `${percent}%`}</span>}
        </td>;
      })}
    </tr>)}</tbody>
    <tfoot>
      <tr className="board-total-row"><th scope="row">Total planificado a producir</th>{dayTotals.map(({ day, total }) => <td key={day} data-day={day} data-total={total} data-column-label={`${weekdayLabel(day)} ${parseDate(day).getDate()}`} aria-label={`${weekdayLabel(day)} ${parseDate(day).getDate()}: ${number.format(total)} ${total === 1 ? "unidad" : "unidades"} planificadas`}><strong>{number.format(total)}</strong><small>u.</small></td>)}</tr>
      <tr className="board-produced-row"><th scope="row">Total producido</th>{producedDayTotals.map(({ day, total }) => <td key={day} data-day={day} data-produced-total={total} data-column-label={`${weekdayLabel(day)} ${parseDate(day).getDate()}`} aria-label={`${weekdayLabel(day)} ${parseDate(day).getDate()}: ${number.format(total)} ${total === 1 ? "unidad" : "unidades"} producidas`}><strong>{number.format(total)}</strong><small>u.</small></td>)}</tr>
      <tr className="board-capacity-row"><th scope="row">Uso de capacidad normal</th>{normalDayTotals.map(({ day, missing, percent }) => <td key={day} data-day={day} data-capacity-percent={percent} data-column-label={`${weekdayLabel(day)} ${parseDate(day).getDate()}`} style={percent === undefined ? undefined : { "--load-hue": String(Math.round(140 * (1 - Math.min(percent, 100) / 100))) } as CSSProperties} aria-label={missing ? `${weekdayLabel(day)} ${parseDate(day).getDate()}: capacidad sin calcular` : `${weekdayLabel(day)} ${parseDate(day).getDate()}: ${percent ?? 0}% de la capacidad normal utilizada`}><strong>{missing ? "Sin calcular" : `${percent ?? 0}%`}</strong></td>)}</tr>
    </tfoot>
  </table></div>;
}

type Step = 0 | 1 | 2 | 3;
const steps = ["Días", "Quién produce", "Cantidades", "Confirmar"];

function lineProductKind(line: OrderLine, products: Product[]) {
  const catalogKind = products.find((product) => product.id === line.productId)?.kind;
  if (catalogKind) return catalogKind;
  if (/^\s*pallets?\b/i.test(line.product)) return "Pallet";
  if (/^\s*bins?\b/i.test(line.product)) return "Bin";
  if (/^\s*parrillas?\b/i.test(line.product)) return "Piso";
  return undefined;
}

export function PlanProductionWizard({ order, products, pendingOnly = false, onClose, onSaved, onConfigure }: { order: OperationOrder; products: Product[]; pendingOnly?: boolean; onClose: () => void; onSaved: (order: OperationOrder) => void; onConfigure: (clientId: string, productIds: Array<number | string>, validFrom: string) => void }) {
  const existingDrafts = useMemo(() => order.lines.flatMap((line) => (line.productionAllocations ?? []).filter((item) => item.status === "draft").map((item) => ({ line, item }))), [order.lines]);
  const fixed = useMemo(() => order.lines.flatMap((line) => (line.productionAllocations ?? []).filter((item) => item.status === "confirmed" || item.status === "completed").map((item) => ({ line, item }))), [order.lines]);
  const initialAnchor = existingDrafts[0]?.item.plannedDate ?? (pendingOnly ? dateKey(new Date()) : order.productionDate ?? dateKey(new Date()));
  const [weekStart, setWeekStart] = useState(() => startOfWeek(parseDate(initialAnchor)));
  const [step, setStep] = useState<Step>(0);
  const [selectedDays, setSelectedDays] = useState<string[]>(() => [...new Set(existingDrafts.map(({ item }) => item.plannedDate))].sort());
  const [selectedResources, setSelectedResources] = useState<string[]>(() => [...new Set(existingDrafts.map(({ item }) => String(item.productionResourceId ?? item.resourceId ?? "")).filter(Boolean))]);
  const [lineId, setLineId] = useState(order.lines[0]?.id ?? "");
  const [quantities, setQuantities] = useState<Record<string, number>>(() => Object.fromEntries(existingDrafts.map(({ line, item }) => [`${line.id}|${String(item.productionResourceId ?? item.resourceId)}|${item.plannedDate}`, item.plannedQuantity])));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const days = useMemo(() => weekDays(weekStart), [weekStart]);
  const allDays = useMemo(() => [...new Set([...days, ...selectedDays])].sort(), [days, selectedDays]);
  const { capacity, error: capacityError } = useCapacity(allDays[0], allDays.at(-1)!);
  const resources = useMemo(() => (capacity?.production.resources ?? []).filter((resource) => resource.active && order.lines.some((line) => canProduceProductKind(resource, lineProductKind(line, products)))).sort((left, right) => Number(left.resourceType === "external_supplier") - Number(right.resourceType === "external_supplier") || left.displayOrder - right.displayOrder), [capacity, order.lines, products]);
  const resourceFitsLine = (resource: ProductionResource, line: OrderLine) => canProduceProductKind(resource, lineProductKind(line, products));
  const sortedDays = useMemo(() => [...selectedDays].sort(), [selectedDays]);
  const key = (line: string, resource: string, day: string) => `${line}|${resource}|${day}`;
  const fixedFor = (line: OrderLine) => Math.min(line.quantity, fixed.filter((entry) => entry.line.id === line.id).reduce((sum, entry) => sum + (entry.item.status === "completed" ? entry.item.actualQuantity ?? 0 : entry.item.plannedQuantity), 0));
  const assignedFor = (line: OrderLine) => sortedDays.reduce((sum, day) => sum + selectedResources.reduce((inner, resource) => inner + (quantities[key(line.id, resource, day)] ?? 0), 0), 0);
  const remainingFor = (line: OrderLine) => line.quantity - lineFromStock(line) - fixedFor(line) - assignedFor(line);
  const plannedAt = (resource: string, day: string) => order.lines.map((line) => ({ clientProductId: line.clientProductId, quantity: quantities[key(line.id, resource, day)] ?? 0 }));
  const currentLine = order.lines.find((line) => line.id === lineId) ?? order.lines[0];
  const toggleDay = (day: string) => setSelectedDays((current) => current.includes(day) ? current.filter((item) => item !== day) : [...current, day].sort());
  const toggleResource = (id: string) => setSelectedResources((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);

  const autoDistribute = () => {
    if (!capacity || !selectedResources.length || !sortedDays.length) return;
    setQuantities((current) => {
      const next = { ...current };
      for (const line of order.lines) {
        for (const day of sortedDays) for (const resource of selectedResources) delete next[key(line.id, resource, day)];
        let remaining = line.quantity - fixedFor(line);
        const cells = sortedDays.flatMap((day) => selectedResources.filter((resourceId) => { const resource = resources.find((item) => String(item.id) === resourceId); return resource && resourceFitsLine(resource, line); }).map((resource) => ({ day, resource })));
        // Primero hasta el rendimiento normal de cada recurso, luego el resto en partes iguales.
        for (const cell of cells) {
          if (remaining <= 0) break;
          const resource = resources.find((item) => String(item.id) === cell.resource);
          const rule = resource ? ruleFor(capacity.production.rules, resource.id, line.clientProductId, cell.day) : undefined;
          const othersLoad = resource ? cellLoad(capacity, resource, cell.day, order.id, []) : undefined;
          const alreadyPlanned = order.lines.reduce((sum, item) => sum + (next[key(item.id, cell.resource, cell.day)] ?? 0), 0);
          const used = Math.round(((othersLoad?.percent ?? 0) / 100) * (rule?.normalUnitsPerDay ?? 0)) + alreadyPlanned;
          const room = rule ? Math.max(rule.normalUnitsPerDay - used, 0) : 0;
          const amount = Math.min(room, remaining);
          if (amount > 0) { next[key(line.id, cell.resource, cell.day)] = amount; remaining -= amount; }
        }
        if (remaining > 0 && cells.length) {
          const base = Math.floor(remaining / cells.length);
          cells.forEach((cell, index) => {
            const amount = base + (index < remaining % cells.length ? 1 : 0);
            if (amount > 0) next[key(line.id, cell.resource, cell.day)] = (next[key(line.id, cell.resource, cell.day)] ?? 0) + amount;
          });
          remaining = 0;
        }
      }
      return next;
    });
  };

  const problems = capacity ? sortedDays.flatMap((day) => selectedResources.map((resource) => { const item = resources.find((entry) => String(entry.id) === resource); const load = item ? cellLoad(capacity, item, day, order.id, plannedAt(resource, day)) : undefined; return load && (load.status === "over" || load.status === "missing") && load.committed > 0 && plannedAt(resource, day).some((entry) => entry.quantity > 0) ? { day, resource: item!, load } : null; }).filter((value): value is { day: string; resource: ProductionResource; load: CellLoad } => Boolean(value))) : [];
  const overAssigned = order.lines.some((line) => remainingFor(line) < 0);
  const totalAssigned = order.lines.reduce((sum, line) => sum + assignedFor(line), 0);
  const missingRuleProducts = capacity ? order.lines.filter((line) => sortedDays.some((day) => selectedResources.some((resourceId) => {
    const quantity = quantities[key(line.id, resourceId, day)] ?? 0;
    return quantity > 0 && !ruleFor(capacity.production.rules, resourceId, line.clientProductId, day);
  }))) : [];
  const canAdvance = step === 0 ? sortedDays.length > 0 : step === 1 ? selectedResources.length > 0 : step === 2 ? totalAssigned > 0 && !overAssigned : true;

  const save = async (configure = false) => {
    setSaving(true); setError("");
    const allocations = order.lines.flatMap((line) => sortedDays.flatMap((day) => selectedResources.map((resource) => ({ orderLineId: line.id, resourceId: resource, plannedDate: day, plannedQuantity: quantities[key(line.id, resource, day)] ?? 0 })))).filter((item) => item.plannedQuantity > 0);
    try {
      const response = await fetch(`/api/orders/${order.id}/production-plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ allocations }) });
      const body = await response.json() as { order?: OperationOrder; error?: string };
      if (!response.ok || !body.order) throw new Error(body.error ?? "No se pudo guardar la planificación.");
      onSaved(body.order);
      if (configure) onConfigure(order.clientId ?? "", missingRuleProducts.map((line) => line.clientProductId).filter((id): id is number | string => id !== undefined), sortedDays[0]);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo guardar la planificación."); }
    finally { setSaving(false); }
  };

  const progress = plannedOrderProgress(order);
  const quantityLabel = pendingOnly ? `${number.format(progress.toSchedule)} unidades por planificar` : `${number.format(progress.pending)} unidades por producir`;
  return <ModalShell title={pendingOnly ? "Planificar pendientes" : "Planificar producción"} description={`${order.client} · ${quantityLabel} · Entrega ${shortDate(getOrderPlannedDate(order))}`} className="plan-wizard-modal" onClose={onClose} dirty={totalAssigned > 0 && !saving}>
    <ol className="wizard-steps" aria-label="Pasos de la planificación">{steps.map((label, index) => <li key={label} className={index === step ? "current" : index < step ? "done" : ""}><button type="button" onClick={() => index <= step && setStep(index as Step)} disabled={index > step}><span>{index < step ? <Check size={13} aria-hidden="true" /> : index + 1}</span>{label}</button></li>)}</ol>
    <div className="wizard-layout">
      <div className="wizard-main">
        {capacityError && <FieldError id="wizard-capacity-error">{capacityError}</FieldError>}
        {!capacity && !capacityError && <LoadingState label="Cargando capacidad" rows={4} />}
        {capacity && step === 0 && <section className="wizard-section" aria-labelledby="wizard-days-title">
          <header><div><h3 id="wizard-days-title">¿Qué días se produce?</h3></div><WeekNavigator label={formatRange(days)} onPrevious={() => setWeekStart((current) => { const next = new Date(current); next.setDate(next.getDate() - 7); return next; })} onNext={() => setWeekStart((current) => { const next = new Date(current); next.setDate(next.getDate() + 7); return next; })} /></header>
          <div className="day-picker">{days.map((day) => { const selected = selectedDays.includes(day); const late = day > getOrderPlannedDate(order); return <button type="button" key={day} className={`${selected ? "selected" : ""} ${late ? "late" : ""}`} aria-pressed={selected} onClick={() => toggleDay(day)}><span>{weekdayLabel(day)}</span><strong>{parseDate(day).getDate()}</strong>{late && <small>Después de la entrega</small>}</button>; })}</div>
          {sortedDays.length > 0 && <p className="wizard-summary-line"><CalendarRange size={16} aria-hidden="true" />Rango de producción: <strong>{sortedDays.length === 1 ? shortDate(sortedDays[0]) : `${shortDate(sortedDays[0])} → ${shortDate(sortedDays.at(-1)!)}`}</strong> · {sortedDays.length} {sortedDays.length === 1 ? "día" : "días"}</p>}
        </section>}
        {capacity && step === 1 && <section className="wizard-section" aria-labelledby="wizard-resources-title">
          <header><div><h3 id="wizard-resources-title">¿Quién lo produce?</h3></div></header>
          <div className="resource-picker">{resources.map((resource) => { const id = String(resource.id); const selected = selectedResources.includes(id); const hasRule = order.lines.some((line) => sortedDays.some((day) => ruleFor(capacity.production.rules, resource.id, line.clientProductId, day))); return <button type="button" key={id} className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => toggleResource(id)}><span className="resource-picker-icon" aria-hidden="true">{resource.resourceType === "external_supplier" ? <Factory size={18} /> : <Users size={18} />}</span><span><strong>{resource.name}</strong><small>{resourceKind(resource)}{hasRule ? "" : " · sin regla para este producto"}</small></span>{selected && <CheckCircle2 size={18} aria-hidden="true" />}</button>; })}</div>
        </section>}
        {capacity && step === 2 && currentLine && <section className="wizard-section" aria-labelledby="wizard-quantities-title">
          <header><div><h3 id="wizard-quantities-title">¿Cuánto por día?</h3></div><button type="button" className="secondary-button" onClick={autoDistribute}>Repartir automáticamente</button></header>
          {pendingOnly && <p className="wizard-note">Faltan {number.format(order.lines.reduce((sum, line) => sum + Math.max(remainingFor(line), 0), 0))} unidades por planificar.</p>}
          {order.lines.length > 1 && <div className="segmented" role="tablist" aria-label="Producto">{order.lines.map((line) => <button type="button" role="tab" key={line.id} aria-selected={line.id === currentLine.id} className={line.id === currentLine.id ? "active" : ""} onClick={() => setLineId(line.id)}>{line.product}<small>{number.format(Math.max(remainingFor(line), 0))} por asignar</small></button>)}</div>}
          <div className="quantity-grid-wrap"><table className="quantity-grid" data-column-filters="off"><thead><tr><th scope="col">Recurso</th>{sortedDays.map((day) => <th scope="col" key={day}>{weekdayLabel(day)} {parseDate(day).getDate()}</th>)}</tr></thead><tbody>{selectedResources.map((resourceId) => { const resource = resources.find((item) => String(item.id) === resourceId); if (!resource || !resourceFitsLine(resource, currentLine)) return null; return <tr key={resourceId}><th scope="row">{resource.name}</th>{sortedDays.map((day) => { const rule = ruleFor(capacity.production.rules, resource.id, currentLine.clientProductId, day); const load = cellLoad(capacity, resource, day, order.id, plannedAt(resourceId, day)); return <td key={day} className={`tone-${loadTone(load)}`}><input type="number" min="0" step="1" inputMode="numeric" aria-label={`${resource.name}, ${weekdayLabel(day)} ${parseDate(day).getDate()}`} value={quantities[key(currentLine.id, resourceId, day)] || ""} placeholder="0" onChange={(event) => setQuantities((current) => ({ ...current, [key(currentLine.id, resourceId, day)]: Math.max(Number(event.target.value) || 0, 0) }))} /><small>{rule ? `normal ${number.format(rule.normalUnitsPerDay)} · máx ${number.format(rule.maximumUnitsPerDay)}` : "Sin regla"}</small></td>; })}</tr>; })}</tbody></table></div>
          <div className="line-progress">{order.lines.map((line) => { const done = line.quantity - remainingFor(line); return <div key={line.id} className={remainingFor(line) < 0 ? "danger" : remainingFor(line) === 0 ? "complete" : ""}><span>{line.product}</span><div role="progressbar" aria-valuemin={0} aria-valuemax={line.quantity} aria-valuenow={done} aria-label={`Asignado de ${line.product}`}><i style={{ width: `${Math.min(done / line.quantity * 100, 100)}%` }} /></div><strong>{number.format(done)} / {number.format(line.quantity)}</strong></div>; })}</div>
          {fixed.length > 0 && <p className="wizard-note">Ya se fabricaron {number.format(fixed.filter((entry) => entry.item.status === "completed").reduce((sum, entry) => sum + (entry.item.actualQuantity ?? 0), 0))} unidades. Cuentan tanto los asignados a {order.client} como los que quedaron en stock general. Las asignaciones confirmadas no se modifican.</p>}
          {overAssigned && <FieldError id="wizard-over">Asignaste más unidades que los del pedido.</FieldError>}
        </section>}
        {capacity && step === 3 && <section className="wizard-section" aria-labelledby="wizard-confirm-title">
          <header><div><h3 id="wizard-confirm-title">Revisá y confirmá</h3></div></header>
          <div className={missingRuleProducts.length ? "wizard-alert" : "wizard-ok"}>
            {missingRuleProducts.length ? <AlertTriangle size={18} aria-hidden="true" /> : <CheckCircle2 size={18} aria-hidden="true" />}
            <div><strong>{missingRuleProducts.length ? "Faltan reglas de rendimiento" : "Reglas de rendimiento configuradas"}</strong>
              {missingRuleProducts.length ? <><span>{missingRuleProducts.map((line) => line.product).join(" · ")}</span><small>Guardá esta planificación y configurá estos productos para el cliente antes de confirmar la capacidad.</small><button type="button" className="secondary-button" disabled={saving} onClick={() => void save(true)}>Ir a configurar</button></> : <small>Los productos y productores elegidos tienen reglas vigentes para estos días.</small>}
            </div>
          </div>
          <ul className="wizard-review">{sortedDays.map((day) => { const entries = selectedResources.flatMap((resource) => order.lines.map((line) => ({ resource: resources.find((item) => String(item.id) === resource), line, quantity: quantities[key(line.id, resource, day)] ?? 0 }))).filter((entry) => entry.quantity > 0); if (!entries.length) return null; return <li key={day}><strong>{weekdayLabel(day)} {shortDate(day)}</strong><div>{entries.map((entry) => <span key={`${entry.resource?.id}-${entry.line.id}`}>{entry.resource?.name} · {entry.line.product} · <b>{number.format(entry.quantity)}</b></span>)}</div></li>; })}</ul>
          {problems.length > 0 ? <div className="wizard-alert"><AlertTriangle size={18} aria-hidden="true" /><div><strong>{problems.length === 1 ? "1 día supera el límite o no tiene regla" : `${problems.length} días superan el límite o no tienen regla`}</strong>{problems.map((problem) => <span key={`${problem.day}-${problem.resource.id}`}>{problem.resource.name} · {weekdayLabel(problem.day)} {parseDate(problem.day).getDate()}: {loadCopy[problem.load.status]}</span>)}<small>Podés guardar igual y ajustar después.</small></div></div> : <div className="wizard-ok"><CheckCircle2 size={18} aria-hidden="true" />Todo dentro de la capacidad.</div>}
          <FieldError id="wizard-error">{error}</FieldError>
        </section>}
      </div>
      {capacity && <aside className="wizard-calendar" aria-label="Capacidad en paralelo">
        <h4>Capacidad en paralelo</h4>
        {!selectedResources.length || !sortedDays.length ? <p className="wizard-calendar-empty">Elegí días y recursos para ver la carga de cada uno.</p> : <div className="parallel-grid" style={{ gridTemplateColumns: `minmax(70px, 1fr) repeat(${sortedDays.length}, minmax(0, 1fr))` }}>
          <span />{sortedDays.map((day) => <span key={day} className="parallel-day">{weekdayLabel(day).slice(0, 2)} {parseDate(day).getDate()}</span>)}
          {selectedResources.map((resourceId) => { const resource = resources.find((item) => String(item.id) === resourceId); if (!resource) return null; return [<span key={`${resourceId}-name`} className="parallel-name">{resource.name}</span>, ...sortedDays.map((day) => { const load = cellLoad(capacity, resource, day, order.id, plannedAt(resourceId, day)); return <span key={`${resourceId}-${day}`} className={`parallel-cell tone-${loadTone(load)}`} title={`${resource.name} · ${shortDate(day)}: ${toneCopy[loadTone(load)]}${load.status === "missing" ? "" : ` · ${load.percent ?? 0}%`}`}>{load.status === "missing" ? "?" : `${load.percent ?? 0}%`}</span>; })]; })}
        </div>}
        <ParallelLegend />
      </aside>}
    </div>
    <div className="modal-actions wizard-actions">
      <button type="button" className="secondary-button" onClick={() => step === 0 ? onClose() : setStep((step - 1) as Step)}>{step === 0 ? "Cancelar" : "Atrás"}</button>
      {step < 3 ? <button type="button" className="primary-button" disabled={!canAdvance} onClick={() => setStep((step + 1) as Step)}>Continuar</button> : <AsyncButton type="button" className="primary-button" loading={saving} onClick={() => void save()}>Guardar planificación</AsyncButton>}
    </div>
  </ModalShell>;
}

/** Producción: pedidos por planificar + calendario interno por recurso. */
type StockStep = 0 | 1 | 2 | 3 | 4;
const stockSteps = ["Productos", "Días", "Quién produce", "Cantidades", "Confirmar"];
const kindFilterLabels: Record<string, string> = { Pallet: "Pallet", Bin: "Bin", Piso: "Parrilla" };

/** Variante: todo lo que describe al producto después de tipo, medida y modelo (taco, corte, terminación, HT…). */
function productVariant(product: Product, levels: ProductLevel[]) {
  const attributes = product.attributes ?? {};
  const ordered = levels.map((level) => level.id).filter((id) => id !== "medida" && id !== "modelo");
  const rest = Object.keys(attributes).filter((id) => id !== "medida" && id !== "modelo" && !ordered.includes(id));
  return [...ordered, ...rest].map((id) => attributes[id]?.trim()).filter(Boolean).join(" · ") || (product.requiresTreatment ? "Con HT" : "Sin HT");
}

/** Producción por adelantado: igual que planificar un pedido, pero primero se eligen los productos que van a stock. */
function StockProductionWizard({ products, levels, onClose, onSaved }: { products: Product[]; levels: ProductLevel[]; onClose: () => void; onSaved: (count: number) => Promise<void> }) {
  const producible = useMemo(() => products.filter((product) => product.stockActive !== false).sort((left, right) => (left.code ?? "").localeCompare(right.code ?? "", "es", { numeric: true }) || productLabel(left).localeCompare(productLabel(right), "es")), [products]);
  const [step, setStep] = useState<StockStep>(0);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [measure, setMeasure] = useState("");
  const [model, setModel] = useState("");
  const [variant, setVariant] = useState("");
  const [targets, setTargets] = useState<Record<string, number>>({});
  const [picked, setPicked] = useState<string[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()));
  const [selectedDays, setSelectedDays] = useState<string[]>([]);
  const [selectedResources, setSelectedResources] = useState<string[]>([]);
  const [lineId, setLineId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const variantOf = useCallback((product: Product) => productVariant(product, levels), [levels]);
  const byKind = producible.filter((product) => !kind || product.kind === kind);
  const byMeasure = byKind.filter((product) => !measure || (product.measure ?? "") === measure);
  const byModel = byMeasure.filter((product) => !model || (product.attributes?.modelo ?? "") === model);
  const byVariant = byModel.filter((product) => !variant || variantOf(product) === variant);
  const queryWords = searchWords(query);
  const suggestions = queryWords.length ? producible.filter((product) => matchesWords(searchText([productLabel(product), product.code, product.measure, product.kind === "Piso" ? "Parrilla" : product.kind, ...Object.values(product.attributes ?? {})]), queryWords)).slice(0, 12) : [];
  // Con los cuatro filtros elegidos queda el producto exacto para agregar.
  const filterResult = variant ? byVariant : [];
  const distinct = (values: Array<string | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value?.trim())))].sort((left, right) => left.localeCompare(right, "es", { numeric: true }));
  const kindOptions = distinct(producible.map((product) => product.kind));
  const measureOptions = distinct(byKind.map((product) => product.measure));
  const modelOptions = distinct(byMeasure.map((product) => product.attributes?.modelo));
  const variantOptions = distinct(byModel.map(variantOf));

  const pickedProducts = picked.map((id) => producible.find((product) => product.id === id)).filter((product): product is Product => Boolean(product));
  const lines = useMemo(() => producible.filter((product) => picked.includes(product.id) && (targets[product.id] ?? 0) > 0), [producible, picked, targets]);
  const addProduct = (product: Product) => { setPicked((current) => current.includes(product.id) ? current : [...current, product.id]); setQuery(""); setSearchOpen(false); setHighlight(0); setVariant(""); };
  const removeProduct = (id: string) => { setPicked((current) => current.filter((item) => item !== id)); setTargets((current) => { const next = { ...current }; delete next[id]; return next; }); };
  const totalTarget = lines.reduce((sum, product) => sum + (targets[product.id] ?? 0), 0);
  const days = useMemo(() => weekDays(weekStart), [weekStart]);
  const allDays = useMemo(() => [...new Set([...days, ...selectedDays])].sort(), [days, selectedDays]);
  const { capacity, error: capacityError } = useCapacity(allDays[0], allDays.at(-1)!);
  const resources = useMemo(() => (capacity?.production.resources ?? []).filter((resource) => resource.active && lines.some((product) => canProduceProductKind(resource, product.kind))).sort((left, right) => Number(left.resourceType === "external_supplier") - Number(right.resourceType === "external_supplier") || left.displayOrder - right.displayOrder), [capacity, lines]);
  const sortedDays = useMemo(() => [...selectedDays].sort(), [selectedDays]);
  const key = (product: string, resource: string, day: string) => `${product}|${resource}|${day}`;
  const assignedFor = (product: Product) => sortedDays.reduce((sum, day) => sum + selectedResources.reduce((inner, resource) => inner + (quantities[key(product.id, resource, day)] ?? 0), 0), 0);
  const remainingFor = (product: Product) => (targets[product.id] ?? 0) - assignedFor(product);
  const plannedAt = (resource: string, day: string) => lines.map((product) => ({ productId: product.id, quantity: quantities[key(product.id, resource, day)] ?? 0 }));
  const currentLine = lines.find((product) => product.id === lineId) ?? lines[0];
  const totalAssigned = lines.reduce((sum, product) => sum + assignedFor(product), 0);
  const overAssigned = lines.some((product) => remainingFor(product) < 0);
  const canAdvance = step === 0 ? pickedProducts.length > 0 && pickedProducts.every((product) => (targets[product.id] ?? 0) > 0) : step === 1 ? sortedDays.length > 0 : step === 2 ? selectedResources.length > 0 : step === 3 ? totalAssigned > 0 && !overAssigned : true;
  const toggleDay = (day: string) => setSelectedDays((current) => current.includes(day) ? current.filter((item) => item !== day) : [...current, day].sort());
  const toggleResource = (id: string) => setSelectedResources((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const clearFilters = () => { setKind(""); setMeasure(""); setModel(""); setVariant(""); };

  const autoDistribute = () => {
    setQuantities((current) => {
      const next = { ...current };
      for (const product of lines) {
        for (const day of sortedDays) for (const resource of selectedResources) delete next[key(product.id, resource, day)];
        const cells = sortedDays.flatMap((day) => selectedResources.filter((resourceId) => { const resource = resources.find((item) => String(item.id) === resourceId); return resource && canProduceProductKind(resource, product.kind); }).map((resource) => ({ day, resource })));
        const total = targets[product.id] ?? 0;
        if (!cells.length || total <= 0) continue;
        const base = Math.floor(total / cells.length);
        cells.forEach((cell, index) => { const amount = base + (index < total % cells.length ? 1 : 0); if (amount > 0) next[key(product.id, cell.resource, cell.day)] = amount; });
      }
      return next;
    });
  };

  const save = async () => {
    setSaving(true); setError("");
    const allocations = lines.flatMap((product) => sortedDays.flatMap((day) => selectedResources.map((resource) => ({ productId: product.id, resourceId: resource, plannedDate: day, plannedQuantity: quantities[key(product.id, resource, day)] ?? 0 })))).filter((item) => item.plannedQuantity > 0);
    try {
      const response = await fetch("/api/stock-production", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allocations, note }) });
      const body = await response.json() as { allocations?: unknown[]; error?: string };
      if (!response.ok) throw new Error(body.error ?? "No se pudo planificar la producción para stock.");
      await onSaved(body.allocations?.length ?? allocations.length);
      onClose();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "No se pudo planificar la producción para stock."); }
    finally { setSaving(false); }
  };

  const description = lines.length ? `${lines.length} ${lines.length === 1 ? "producto" : "productos"} · ${number.format(totalTarget)} unidades a producir · entra directo a stock` : "Producción sin pedido. El resultado entra directo a stock.";
  return <ModalShell title="Producir para stock" description={description} className="plan-wizard-modal stock-production-wizard" onClose={onClose} dirty={totalTarget > 0 && !saving}>
    <ol className="wizard-steps" aria-label="Pasos de la planificación">{stockSteps.map((label, index) => <li key={label} className={index === step ? "current" : index < step ? "done" : ""}><button type="button" onClick={() => index <= step && setStep(index as StockStep)} disabled={index > step}><span>{index < step ? <Check size={13} aria-hidden="true" /> : index + 1}</span>{label}</button></li>)}</ol>
    <div className={step === 0 ? "wizard-layout single" : "wizard-layout"}>
      <div className="wizard-main">
        {step === 0 && <section className="wizard-section stock-product-picker" aria-labelledby="stock-products-title">
          <header><div><h3 id="stock-products-title">¿Qué productos se producen?</h3></div>{pickedProducts.length > 0 && <span className="stock-picker-count">{pickedProducts.length} {pickedProducts.length === 1 ? "agregado" : "agregados"} · {number.format(totalTarget)} u.</span>}</header>
          <div className="stock-picker-search-wrap">
            <label className="search-field stock-picker-search"><Search size={16} aria-hidden="true" /><span className="sr-only">Buscar producto</span><input type="search" role="combobox" aria-expanded={searchOpen && suggestions.length > 0} aria-controls="stock-picker-suggestions" aria-autocomplete="list" value={query} placeholder="Buscar por código, nombre o medida" onFocus={() => setSearchOpen(true)} onBlur={() => window.setTimeout(() => setSearchOpen(false), 150)} onChange={(event) => { setQuery(event.target.value); setSearchOpen(true); setHighlight(0); }} onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setHighlight((current) => Math.min(current + 1, suggestions.length - 1)); }
              else if (event.key === "ArrowUp") { event.preventDefault(); setHighlight((current) => Math.max(current - 1, 0)); }
              else if (event.key === "Enter" && suggestions[highlight]) { event.preventDefault(); addProduct(suggestions[highlight]); }
              else if (event.key === "Escape") setSearchOpen(false);
            }} /></label>
            {searchOpen && queryWords.length > 0 && <ul id="stock-picker-suggestions" className="stock-picker-suggestions" role="listbox" aria-label="Productos encontrados">{suggestions.length ? suggestions.map((product, index) => { const added = picked.includes(product.id); return <li key={product.id} role="option" aria-selected={index === highlight}><button type="button" className={index === highlight ? "active" : ""} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setHighlight(index)} onClick={() => addProduct(product)}><span>{productLabel(product)}</span><small>{added ? "Ya agregado" : `Código ${product.code || "—"}`}</small></button></li>; }) : <li className="stock-picker-empty">Ningún producto coincide.</li>}</ul>}
          </div>
          <div className="stock-picker-filters">
            <label>Tipo<select value={kind} onChange={(event) => { setKind(event.target.value); setMeasure(""); setModel(""); setVariant(""); }}><option value="">Todos</option>{kindOptions.map((value) => <option key={value} value={value}>{kindFilterLabels[value] ?? value}</option>)}</select></label>
            <label>Medida<select value={measure} onChange={(event) => { setMeasure(event.target.value); setModel(""); setVariant(""); }}><option value="">Todas</option>{measureOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
            <label>Modelo<select value={model} onChange={(event) => { setModel(event.target.value); setVariant(""); }}><option value="">Todos</option>{modelOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
            <label>Variante<select value={variant} onChange={(event) => setVariant(event.target.value)}><option value="">Elegir</option>{variantOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
          </div>
          {filterResult.length > 0 && <div className="stock-picker-result">{filterResult.map((product) => { const added = picked.includes(product.id); return <div key={product.id} className={added ? "added" : ""}><span className="stock-picker-result-icon" aria-hidden="true">{added ? <Check size={18} /> : <Plus size={18} />}</span><span><small>{added ? "Ya está en la lista" : "Producto encontrado"}</small><strong>{productLabel(product)}</strong><small>Código {product.code || "—"}</small></span><button type="button" className="primary-button" disabled={added} onClick={() => addProduct(product)}>{added ? "Agregado" : "Agregar producto"}</button></div>; })}</div>}
          {(kind || measure || model) && !variant && <div className="stock-picker-hint"><Info size={16} aria-hidden="true" /><span>{variantOptions.length ? `Elegí la variante para agregar el producto (${variantOptions.length} ${variantOptions.length === 1 ? "opción" : "opciones"}).` : "No hay productos con esos filtros."}</span><button type="button" className="secondary-button" onClick={clearFilters}>Limpiar filtros</button></div>}
          {pickedProducts.length > 0 ? <div className="stock-picker-list" aria-label="Productos agregados">{pickedProducts.map((product) => { const value = targets[product.id] ?? 0; return <div key={product.id} className={`order-product-row stock-picker-row ${value > 0 ? "selected" : ""}`}>
            <span><strong>{productLabel(product)}</strong><small>Código {product.code || "—"}</small></span>
            <label className="order-product-qty">A producir<input type="number" min="0" step="1" inputMode="numeric" aria-label={`Unidades de ${productLabel(product)} a producir`} value={value || ""} placeholder="0" onChange={(event) => setTargets((current) => ({ ...current, [product.id]: Math.max(Math.floor(Number(event.target.value) || 0), 0) }))} /></label>
            <button type="button" className="od-icon-button stock-picker-remove" aria-label={`Quitar ${productLabel(product)}`} title="Quitar" onClick={() => removeProduct(product.id)}><X size={16} aria-hidden="true" /></button>
          </div>; })}</div> : <p className="sheet-placeholder">Buscá un producto o elegí Tipo, Medida, Modelo y Variante para agregarlo.</p>}
          {pickedProducts.some((product) => !(targets[product.id] > 0)) && <p className="wizard-note">Indicá cuántas unidades producir de cada producto agregado.</p>}
        </section>}
        {step > 0 && capacityError && <FieldError id="stock-wizard-capacity-error">{capacityError}</FieldError>}
        {step > 0 && !capacity && !capacityError && <LoadingState label="Cargando capacidad" rows={4} />}
        {capacity && step === 1 && <section className="wizard-section" aria-labelledby="stock-days-title">
          <header><div><h3 id="stock-days-title">¿Qué días se produce?</h3></div><WeekNavigator label={formatRange(days)} onPrevious={() => setWeekStart((current) => { const next = new Date(current); next.setDate(next.getDate() - 7); return next; })} onNext={() => setWeekStart((current) => { const next = new Date(current); next.setDate(next.getDate() + 7); return next; })} /></header>
          <div className="day-picker">{days.map((day) => { const selected = selectedDays.includes(day); return <button type="button" key={day} className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => toggleDay(day)}><span>{weekdayLabel(day)}</span><strong>{parseDate(day).getDate()}</strong></button>; })}</div>
          {sortedDays.length > 0 && <p className="wizard-summary-line"><CalendarRange size={16} aria-hidden="true" />Rango de producción: <strong>{sortedDays.length === 1 ? shortDate(sortedDays[0]) : `${shortDate(sortedDays[0])} → ${shortDate(sortedDays.at(-1)!)}`}</strong> · {sortedDays.length} {sortedDays.length === 1 ? "día" : "días"}</p>}
        </section>}
        {capacity && step === 2 && <section className="wizard-section" aria-labelledby="stock-resources-title">
          <header><div><h3 id="stock-resources-title">¿Quién lo produce?</h3></div></header>
          <div className="resource-picker">{resources.map((resource) => { const id = String(resource.id); const selected = selectedResources.includes(id); const hasRule = lines.some((product) => sortedDays.some((day) => ruleFor(capacity.production.rules, resource.id, undefined, day, product.id))); return <button type="button" key={id} className={selected ? "selected" : ""} aria-pressed={selected} onClick={() => toggleResource(id)}><span className="resource-picker-icon" aria-hidden="true">{resource.resourceType === "external_supplier" ? <Factory size={18} /> : <Users size={18} />}</span><span><strong>{resource.name}</strong><small>{resourceKind(resource)}{hasRule ? "" : " · sin regla para estos productos"}</small></span>{selected && <CheckCircle2 size={18} aria-hidden="true" />}</button>; })}</div>
        </section>}
        {capacity && step === 3 && currentLine && <section className="wizard-section" aria-labelledby="stock-quantities-title">
          <header><div><h3 id="stock-quantities-title">¿Cuánto por día?</h3></div><button type="button" className="secondary-button" onClick={autoDistribute}>Repartir automáticamente</button></header>
          {lines.length > 1 && <div className="segmented" role="tablist" aria-label="Producto">{lines.map((product) => <button type="button" role="tab" key={product.id} aria-selected={product.id === currentLine.id} className={product.id === currentLine.id ? "active" : ""} onClick={() => setLineId(product.id)}>{productLabel(product)}<small>{number.format(Math.max(remainingFor(product), 0))} por asignar</small></button>)}</div>}
          <div className="quantity-grid-wrap"><table className="quantity-grid" data-column-filters="off"><thead><tr><th scope="col">Recurso</th>{sortedDays.map((day) => <th scope="col" key={day}>{weekdayLabel(day)} {parseDate(day).getDate()}</th>)}</tr></thead><tbody>{selectedResources.map((resourceId) => { const resource = resources.find((item) => String(item.id) === resourceId); if (!resource || !canProduceProductKind(resource, currentLine.kind)) return null; return <tr key={resourceId}><th scope="row">{resource.name}</th>{sortedDays.map((day) => { const load = cellLoad(capacity, resource, day, undefined, plannedAt(resourceId, day)); const rule = ruleFor(capacity.production.rules, resource.id, undefined, day, currentLine.id); return <td key={day} className={`tone-${loadTone(load)}`}><input type="number" min="0" step="1" inputMode="numeric" aria-label={`${resource.name}, ${weekdayLabel(day)} ${parseDate(day).getDate()}`} value={quantities[key(currentLine.id, resourceId, day)] || ""} placeholder="0" onChange={(event) => setQuantities((current) => ({ ...current, [key(currentLine.id, resourceId, day)]: Math.max(Math.floor(Number(event.target.value) || 0), 0) }))} /><small>{load.status === "missing" ? "Sin regla" : load.status === "free" ? "Libre" : `Ocupado ${load.percent ?? 0}%`}{rule ? ` · normal ${number.format(rule.normalUnitsPerDay)}` : ""}</small></td>; })}</tr>; })}</tbody></table></div>
          <div className="line-progress">{lines.map((product) => { const target = targets[product.id] ?? 0; const done = assignedFor(product); return <div key={product.id} className={remainingFor(product) < 0 ? "danger" : remainingFor(product) === 0 ? "complete" : ""}><span>{productLabel(product)}</span><div role="progressbar" aria-valuemin={0} aria-valuemax={target} aria-valuenow={done} aria-label={`Asignado de ${productLabel(product)}`}><i style={{ width: `${Math.min(done / Math.max(target, 1) * 100, 100)}%` }} /></div><strong>{number.format(done)} / {number.format(target)}</strong></div>; })}</div>
          {overAssigned && <FieldError id="stock-wizard-over">Asignaste más unidades que las elegidas en Productos.</FieldError>}
        </section>}
        {capacity && step === 4 && <section className="wizard-section" aria-labelledby="stock-confirm-title">
          <header><div><h3 id="stock-confirm-title">Revisá y confirmá</h3></div></header>
          <ul className="wizard-review">{sortedDays.map((day) => { const entries = selectedResources.flatMap((resource) => lines.map((product) => ({ resource: resources.find((item) => String(item.id) === resource), product, quantity: quantities[key(product.id, resource, day)] ?? 0 }))).filter((entry) => entry.quantity > 0); if (!entries.length) return null; return <li key={day}><strong>{weekdayLabel(day)} {shortDate(day)}</strong><div>{entries.map((entry) => <span key={`${entry.resource?.id}-${entry.product.id}`}>{entry.resource?.name} · {productLabel(entry.product)} · <b>{number.format(entry.quantity)}</b></span>)}</div></li>; })}</ul>
          {lines.some((product) => remainingFor(product) > 0) && <div className="wizard-alert"><AlertTriangle size={18} aria-hidden="true" /><div><strong>Quedan unidades sin asignar</strong>{lines.filter((product) => remainingFor(product) > 0).map((product) => <span key={product.id}>{productLabel(product)}: faltan {number.format(remainingFor(product))}</span>)}<small>Podés guardar igual: se planifica solo lo asignado.</small></div></div>}
          <label className="stock-wizard-note">Observación opcional<textarea rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></label>
          <FieldError id="stock-wizard-error">{error}</FieldError>
        </section>}
      </div>
      {step > 0 && capacity && <aside className="wizard-calendar" aria-label="Capacidad en paralelo">
        <h4>Capacidad en paralelo</h4>
        {!selectedResources.length || !sortedDays.length ? <p className="wizard-calendar-empty">Elegí días y recursos para ver la carga de cada uno.</p> : <div className="parallel-grid" style={{ gridTemplateColumns: `minmax(70px, 1fr) repeat(${sortedDays.length}, minmax(0, 1fr))` }}>
          <span />{sortedDays.map((day) => <span key={day} className="parallel-day">{weekdayLabel(day).slice(0, 2)} {parseDate(day).getDate()}</span>)}
          {selectedResources.map((resourceId) => { const resource = resources.find((item) => String(item.id) === resourceId); if (!resource) return null; return [<span key={`${resourceId}-name`} className="parallel-name">{resource.name}</span>, ...sortedDays.map((day) => { const load = cellLoad(capacity, resource, day, undefined, plannedAt(resourceId, day)); return <span key={`${resourceId}-${day}`} className={`parallel-cell tone-${loadTone(load)}`} title={`${resource.name} · ${shortDate(day)}: ${toneCopy[loadTone(load)]}${load.status === "missing" ? "" : ` · ${load.percent ?? 0}%`}`}>{load.status === "missing" ? "?" : `${load.percent ?? 0}%`}</span>; })]; })}
        </div>}
        <ParallelLegend />
      </aside>}
    </div>
    <div className="modal-actions wizard-actions">
      <button type="button" className="secondary-button" onClick={() => step === 0 ? onClose() : setStep((step - 1) as StockStep)}>{step === 0 ? "Cancelar" : "Atrás"}</button>
      {step < 4 ? <button type="button" className="primary-button" disabled={!canAdvance} onClick={() => setStep((step + 1) as StockStep)}>Continuar</button> : <AsyncButton type="button" className="primary-button" loading={saving} disabled={!totalAssigned} onClick={() => void save()}>Guardar planificación</AsyncButton>}
    </div>
  </ModalShell>;
}

export default function ProductionPlanningView({ orders, products, levels, refreshKey, onPlan, onPlanPending, onOpenOrder, onOrderChanged }: { orders: OperationOrder[]; products: Product[]; levels: ProductLevel[]; refreshKey: number; onPlan: (order: OperationOrder) => void; onPlanPending: (order: OperationOrder) => void; onOpenOrder: (id: string) => void; onOrderChanged: (id: string) => Promise<void> }) {
  const [weekStart, setWeekStart] = useState(() => startOfWeek(new Date()));
  const [selectedAssignment, setSelectedAssignment] = useState<{ assignment: ProductionAssignmentSummary; resource: ProductionResource; day: string } | null>(null);
  const [moveError, setMoveError] = useState("");
  const [moveMessage, setMoveMessage] = useState("");
  const [moving, setMoving] = useState(false);
  const [stockModal, setStockModal] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const days = useMemo(() => weekDays(weekStart, 6), [weekStart]);
  const { capacity, error, loading, load } = useCapacity(days[0], days.at(-1)!, refreshKey);
  const selectedProduct = selectedAssignment && products.find((product) => product.id === selectedAssignment.assignment.productId);
  const moveAssignment = async (id: number | string, day: string) => {
    if (moving) return;
    const current = capacity?.production.days.flatMap((item) => item.resources.flatMap((resource) => resource.assignments.map((assignment) => ({ assignment, day: item.date })))).find((item) => String(item.assignment.id) === String(id));
    if (!current || current.day === day) return;
    setMoving(true); setMoveError(""); setMoveMessage("");
    try {
      const response = await fetch(`/api/production-allocations/${encodeURIComponent(String(id))}/move`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ plannedDate: day }) });
      const body = await response.json() as { orderId?: string; error?: string };
      if (!response.ok || !body.orderId) throw new Error(body.error ?? "No se pudo mover el pedido.");
      await Promise.all([load(), body.orderId === STOCK_PRODUCTION_ORDER_ID ? Promise.resolve() : onOrderChanged(body.orderId)]);
      setMoveMessage(`Asignación movida al ${shortDate(day)}. Quedó en borrador para revisar la capacidad de ese día.`);
    } catch (caught) { setMoveError(caught instanceof Error ? caught.message : "No se pudo mover el pedido."); }
    finally { setMoving(false); }
  };
  const cancelStockAssignment = async (id: number | string) => {
    if (!window.confirm("¿Cancelar esta producción para stock? Se libera ese día del calendario.")) return;
    setCancelling(true); setMoveError("");
    try {
      const response = await fetch(`/api/stock-production/${encodeURIComponent(String(id))}`, { method: "DELETE" });
      const body = await response.json() as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "No se pudo cancelar la producción.");
      setSelectedAssignment(null); await load(); setMoveMessage("Producción para stock cancelada.");
    } catch (caught) { setMoveError(caught instanceof Error ? caught.message : "No se pudo cancelar la producción."); }
    finally { setCancelling(false); }
  };
  const pending = orders.filter((order) => order.productionDefined === false).sort((left, right) => getOrderPlannedDate(left).localeCompare(getOrderPlannedDate(right)));
  const planned = orders.filter((order) => order.productionDefined !== false && order.productionDate).sort((left, right) => (left.productionDate ?? "").localeCompare(right.productionDate ?? "")).slice(0, 12);
  const plannedWithProgress = planned.map((order) => ({ order, progress: plannedOrderProgress(order) }));
  return <div className="phase-page">
    <section className="module-surface phase-queue" aria-labelledby="production-queue-title">
      <header className="phase-header"><div><h2 id="production-queue-title">Pedidos sin producción definida</h2></div>{pending.length > 0 && <span className="count-pill warning">{pending.length} por planificar</span>}</header>
      {pending.length ? <div className="queue-list">{pending.map((order) => <article key={order.id} className="queue-card"><div className="queue-card-main"><strong>{order.client}</strong><span>{order.lines.map((line) => `${line.product} × ${number.format(line.quantity)}${lineFromStock(line) ? ` (${number.format(lineFromStock(line))} desde stock)` : ""}`).join(" · ")}</span></div><div className="queue-card-meta"><small>Entrega</small><strong>{shortDate(getOrderPlannedDate(order))}</strong></div><div className="queue-card-meta"><small>A producir</small><strong>{number.format(order.lines.reduce((sum, line) => sum + Math.max(line.quantity - lineFromStock(line), 0), 0))}</strong></div><button type="button" className="primary-button" onClick={() => onPlan(order)}>Planificar</button></article>)}</div> : <EmptyState icon={CheckCircle2} title="No hay pedidos sin planificación inicial" />}
    </section>
    <section className="module-surface" aria-labelledby="production-board-title">
      <header className="phase-header"><div><h2 id="production-board-title">Calendario interno</h2></div><button type="button" className="primary-button" onClick={() => setStockModal(true)} disabled={!capacity}><Plus size={16} aria-hidden="true" />Producir para stock</button><WeekNavigator label={formatRange(days)} onPrevious={() => setWeekStart((current) => { const next = new Date(current); next.setDate(next.getDate() - 7); return next; })} onNext={() => setWeekStart((current) => { const next = new Date(current); next.setDate(next.getDate() + 7); return next; })} /></header>
      {error && <FieldError id="production-board-error">{error}</FieldError>}
      {moveError && <FieldError id="production-move-error">{moveError}</FieldError>}
      {moveMessage && <p className="board-saving" role="status">{moveMessage}</p>}
      {moving && <p className="board-saving" role="status">Moviendo asignación…</p>}
      {loading && !capacity ? <LoadingState label="Cargando calendario" rows={5} /> : capacity && <ProductionBoard capacity={capacity} days={days} products={products} onSelectAssignment={(assignment, resource, day) => setSelectedAssignment({ assignment, resource, day })} onMoveAssignment={moveAssignment} />}
    </section>
    {plannedWithProgress.length > 0 && <section className="module-surface production-planned-section" aria-labelledby="production-planned-title">
      <header className="phase-header"><div><h2 id="production-planned-title">Producción planificada</h2></div><span className="count-pill">{plannedWithProgress.length} {plannedWithProgress.length === 1 ? "pedido" : "pedidos"}</span></header>
      <div className="production-table-wrap"><table className="production-planned-table" data-column-filters="off">
        <thead><tr><th scope="col">Cliente</th><th scope="col">Producción</th><th scope="col">Entrega</th><th scope="col" className="num">Pedido</th><th scope="col" className="num">Producido</th><th scope="col" className="num">Pendiente</th><th scope="col">Avance</th><th scope="col">Estado</th><th scope="col"><span className="sr-only">Acciones</span></th></tr></thead>
        <tbody>{plannedWithProgress.map(({ order, progress }) => {
          const total = Math.max(order.requested, 1);
          const percent = Math.min(Math.round(progress.produced / total * 100), 100);
          const done = progress.produced > 0 && progress.pending === 0;
          const started = progress.produced > 0;
          return <tr key={order.id}>
            <th scope="row">{order.client}</th>
            <td>{productionRangeLabel(order)}</td>
            <td>{shortDate(getOrderRequestedDate(order))}</td>
            <td className="num">{number.format(order.requested)}</td>
            <td className="num">{number.format(progress.produced)}</td>
            <td className="num">{number.format(progress.pending)}</td>
            <td><div className="planned-progress" role="img" aria-label={`${percent}% producido`}><i style={{ width: `${percent}%` }} /><span>{percent}%</span></div></td>
            <td><span className={`status-badge ${done ? "shipped" : started ? "produced" : "planned"}`}>{done ? "Completada" : started ? "Produciendo" : "Planificada"}</span></td>
            <td className="planned-actions">
              {progress.toSchedule > 0 && <button type="button" className="od-icon-button" onClick={() => onPlanPending(order)} aria-label={`Planificar los ${number.format(progress.toSchedule)} unidades pendientes de ${order.client}`} title={`Planificar ${number.format(progress.toSchedule)} unidades pendientes`}><Plus size={18} aria-hidden="true" /></button>}
              <button type="button" className="od-icon-button" onClick={() => onPlan(order)} aria-label={`Replanificar producción de ${order.client}`} title="Replanificar"><CalendarClock size={18} aria-hidden="true" /></button>
            </td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>}
    {selectedAssignment && <ModalShell title="Detalle de producción" description={selectedAssignment.assignment.orderReference} onClose={() => setSelectedAssignment(null)} className="production-detail-modal">
      <dl className="production-detail-list">
        <div><dt>Producto</dt><dd>{selectedProduct ? productLabel(selectedProduct) : selectedAssignment.assignment.productName}</dd></div>
        {selectedProduct?.code && <div><dt>Código</dt><dd>{selectedProduct.code}</dd></div>}
        {selectedProduct && <div><dt>Tipo</dt><dd>{selectedProduct.kind}</dd></div>}
        {selectedProduct && levels.filter((level) => selectedProduct.attributes?.[level.id]).map((level) => <div key={level.id}><dt>{level.label}</dt><dd>{selectedProduct.attributes?.[level.id]}</dd></div>)}
        <div><dt>Cliente</dt><dd>{selectedAssignment.assignment.client}</dd></div>
        <div><dt>Quién produce</dt><dd>{selectedAssignment.resource.name}</dd></div>
        <div><dt>Fecha</dt><dd>{shortDate(selectedAssignment.day)}</dd></div>
        <div><dt>Planificado</dt><dd>{number.format(selectedAssignment.assignment.plannedQuantity)} unidades</dd></div>
        {selectedAssignment.assignment.actualQuantity !== undefined && <div><dt>Producido</dt><dd>{number.format(selectedAssignment.assignment.actualQuantity)} unidades</dd></div>}
        {selectedAssignment.assignment.resultDestination && <div><dt>Destino real</dt><dd>{selectedAssignment.assignment.resultDestination === "stock" ? "Stock" : selectedAssignment.assignment.client}</dd></div>}
        <div><dt>Estado</dt><dd>{selectedAssignment.assignment.status === "confirmed" ? "Confirmado" : selectedAssignment.assignment.status === "completed" ? "Completado" : "Borrador"}</dd></div>
      </dl>
      {selectedAssignment.assignment.forStock
        ? <div className="modal-actions">{selectedAssignment.assignment.status !== "completed" && <AsyncButton type="button" className="secondary-button" loading={cancelling} onClick={() => void cancelStockAssignment(selectedAssignment.assignment.id)}>Cancelar esta producción</AsyncButton>}</div>
        : <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => { const id = selectedAssignment.assignment.orderId; setSelectedAssignment(null); onOpenOrder(id); }}>Ver pedido completo</button></div>}
    </ModalShell>}
    {stockModal && <StockProductionWizard products={products} levels={levels} onClose={() => setStockModal(false)} onSaved={async (count) => { await load(); setMoveMessage(`Se planificaron ${count} ${count === 1 ? "día" : "días"} de producción para stock.`); }} />}
  </div>;
}
