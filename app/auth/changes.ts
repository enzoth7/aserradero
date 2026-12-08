/** Traduce una operación de la API a una frase legible para Logs, con lo que cambió. */
import { callApi } from "../mcp/bridge";
import type { AuditChange } from "./audit";

type Data = Record<string, unknown>;
type EntityKind = "order" | "product" | "client" | "provider" | "user";
type Rule = { method: string; path: RegExp; summary: string | ((body: Data) => string); entity?: EntityKind };

const rule = (method: string, path: string, summary: Rule["summary"], entity?: EntityKind): Rule => ({ method, path: new RegExp(`^/api/${path.replace(/:id/g, "([^/]+)")}$`), summary, entity });

const shipmentSteps: Record<string, string> = { ready: "Marcó un viaje como pronto", loaded: "Marcó un viaje como cargado", dispatched: "Despachó un viaje", delivered: "Marcó un viaje como entregado", cancelled: "Canceló un viaje" };
const updates: Record<string, string> = { entrega: "Registró una entrega", direccion: "Cambió la dirección de entrega", despacho: "Registró un despacho", incidencia: "Registró una incidencia" };
const configs: Record<string, string> = { settings: "Cambió la jornada de logística", vehicle: "Editó un vehículo", driver: "Editó un chofer", class: "Cambió el tamaño logístico", location: "Cambió una ubicación", transport_capacity: "Cambió la capacidad de transporte", client_limit: "Cambió los límites de un cliente" };

const rules: Rule[] = [
  rule("POST", "orders", "Creó un pedido", "order"),
  rule("PATCH", "orders/:id", (body) => body.cancelled === true ? "Canceló el pedido" : "Editó el pedido", "order"),
  rule("DELETE", "orders/:id", "Eliminó el pedido", "order"),
  rule("POST", "orders/:id/drying", "Programó el secadero", "order"),
  rule("POST", "orders/:id/production-plan", "Planificó la producción", "order"),
  rule("POST", "orders/:id/shipments", "Creó un viaje", "order"),
  rule("POST", "orders/:id/transport", "Asignó el transporte", "order"),
  rule("POST", "orders/:id/updates", (body) => updates[String(body.kind)] ?? "Registró una novedad", "order"),
  rule("PUT", "order-lines/:id/production-allocations", "Cambió el reparto de producción"),
  rule("PATCH", "order-lines/:id", "Definió si la línea lleva HT"),
  rule("POST", "production-allocations/:id/complete", "Completó una producción"),
  rule("POST", "production-allocations/:id/confirm", "Confirmó una producción"),
  rule("PATCH", "production-allocations/:id/move", "Movió una producción de día"),
  rule("POST", "production-allocations/:id/result", "Cargó el resultado de producción"),
  rule("POST", "stock-production", "Planificó producción para stock"),
  rule("DELETE", "stock-production/:id", "Canceló una producción para stock"),
  rule("PATCH", "shipments/:id", "Editó un viaje"),
  rule("POST", "shipments/:id/reschedule", "Reprogramó un viaje"),
  rule("POST", "shipments/:id/transition", (body) => shipmentSteps[String(body.nextStatus)] ?? "Avanzó un viaje"),
  rule("POST", "products", "Creó un producto", "product"),
  rule("PATCH", "products/:id", "Editó el producto", "product"),
  rule("DELETE", "products/:id", "Eliminó el producto", "product"),
  rule("PUT", "product-levels", "Cambió los niveles de producto"),
  rule("POST", "clients", "Creó un cliente", "client"),
  rule("PATCH", "clients/:id", "Editó el cliente", "client"),
  rule("DELETE", "clients/:id", "Eliminó el cliente", "client"),
  rule("POST", "clients/:id/products", "Habilitó un producto al cliente", "client"),
  rule("POST", "clients/:id/sites", "Agregó una planta al cliente", "client"),
  rule("PATCH", "client-sites/:id", "Editó una planta de un cliente"),
  rule("DELETE", "client-sites/:id", "Quitó una planta de un cliente"),
  rule("PATCH", "client-products/:id", (body) => body.active === false ? "Deshabilitó un producto de un cliente" : "Editó un producto de un cliente"),
  rule("POST", "client-products/:id/assets", "Subió un archivo de producto"),
  rule("DELETE", "client-product-assets/:id", "Quitó un archivo de producto"),
  rule("POST", "providers", "Creó un proveedor", "provider"),
  rule("PATCH", "providers/:id", "Editó el proveedor", "provider"),
  rule("DELETE", "providers/:id", "Eliminó el proveedor", "provider"),
  rule("POST", "users", "Creó un usuario", "user"),
  rule("PATCH", "users/:id", (body) => body.newPassword !== undefined ? "Cambió una contraseña" : body.active === false ? "Deshabilitó un usuario" : body.active === true ? "Habilitó un usuario" : body.permissions !== undefined || body.canViewLogs !== undefined ? "Cambió los permisos de un usuario" : "Editó un usuario", "user"),
  rule("POST", "stock/movements/receipts", "Registró una entrada de stock"),
  rule("POST", "stock/movements/adjustments", "Ajustó el stock"),
  rule("POST", "stock/movements/:id/reverse", "Revirtió un movimiento de stock"),
  rule("POST", "treatment/batches", "Registró un HT"),
  rule("POST", "treatment/batches/:id/reverse", "Revirtió un lote de HT"),
  rule("POST", "treatment/results", "Registró el resultado de HT"),
  rule("PUT", "capacity/adjustments", "Ajustó la capacidad de un día"),
  rule("PUT", "capacity/internal-production", "Cambió la capacidad interna"),
  rule("POST", "capacity/resources", "Creó un recurso de producción"),
  rule("PATCH", "capacity/resources", "Editó un recurso de producción"),
  rule("POST", "capacity/rules", "Creó una regla de rendimiento"),
  rule("PATCH", "capacity/rules", "Editó una regla de rendimiento"),
  rule("DELETE", "capacity/rules", "Eliminó una regla de rendimiento"),
  rule("PUT", "capacity/transport", "Cambió la capacidad de transporte"),
  rule("PUT", "capacity/trip-adjustments", "Cambió los viajes de un día"),
  rule("PUT", "logistics/config", (body) => configs[String(body.kind)] ?? "Cambió la configuración de logística"),
  rule("POST", "logistics/routes/:id", "Calculó la ruta de una salida"),
  rule("POST", "logistics/runs", "Agendó una salida"),
  rule("PATCH", "logistics/runs", "Editó una salida"),
];

export function findRule(method: string, pathname: string) {
  return rules.find((item) => item.method === method && item.path.test(pathname));
}

const labels: Record<string, string> = {
  client: "Cliente", plannedDate: "Fecha de entrega", orderDate: "Fecha del pedido", requestedDeliveryDate: "Entrega pedida", requested: "Cantidad", transport: "Transporte", notes: "Notas", note: "Nota",
  deliveryAddress: "Dirección de entrega", deliveryDateNote: "Aclaración de entrega", productionDate: "Fecha de producción", importArrivalDate: "Llegada de importación", newDate: "Nueva fecha", reason: "Motivo", responsible: "Responsable",
  quantity: "Cantidad", quantityDelta: "Diferencia", actualQuantity: "Cantidad real", actualDate: "Fecha real", deliveredQuantity: "Entregado", remittance: "Remito", date: "Fecha",
  name: "Nombre", address: "Dirección", department: "Departamento", active: "Activo", type: "Tipo", supplies: "Abastece", code: "Código", stockName: "Nombre", measure: "Medida", kind: "Tipo",
  heightCm: "Altura (cm)", requiresTreatment: "Requiere HT", commercialActive: "Activo en catálogo", clientNames: "Clientes", palletClass: "Tamaño", normalUnitsPerDay: "Normal por día", maximumUnitsPerDay: "Máximo por día", tripCapacity: "Viajes por día", scope: "Permiso", canViewLogs: "Administrador",
};
const values: Record<string, string> = { small: "Chico", large: "Grande", unclassified: "Sin clasificar", auto: "Automático", Piso: "Parrilla", pending_treatment: "Pendiente de HT", ready: "Listo", write: "Ver y modificar", read: "Solo lectura" };
const tracked: Record<EntityKind, string[]> = {
  order: ["client", "orderDate", "plannedDate", "requested", "transport", "deliveryAddress", "deliveryDateNote", "productionDate", "importArrivalDate", "notes"],
  product: ["code", "kind", "stockName", "measure", "heightCm", "commercialActive", "clientNames"],
  client: ["name", "address", "department", "active"],
  provider: ["name", "type", "supplies"],
  user: ["name", "scope", "canViewLogs", "active"],
};

const isData = (value: unknown): value is Data => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function show(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Sí" : "No";
  if (Array.isArray(value)) return value.length ? value.map(show).join(", ") : "—";
  const text = String(value);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  return (day ? `${day[3]}/${day[2]}/${day[1]}` : values[text] ?? text).slice(0, 300);
}

function flat(kind: EntityKind, entity: Data | undefined) {
  const result = new Map<string, string>();
  for (const key of tracked[kind]) result.set(labels[key] ?? key, show(entity?.[key]));
  if (kind === "product" && isData(entity?.attributes)) for (const [key, value] of Object.entries(entity.attributes)) result.set(`Nivel ${key}`, show(value));
  return result;
}

function entityLabel(kind: EntityKind, entity: Data | undefined) {
  if (!entity) return null;
  if (kind === "order") return [entity.client, entity.reference].filter(Boolean).join(" · ") || null;
  if (kind === "product") return [entity.code, entity.stockName ?? entity.measure].filter(Boolean).join(" · ") || null;
  return typeof entity.name === "string" ? entity.name : null;
}

async function load(kind: EntityKind, id: string): Promise<Data | undefined> {
  const read = async (path: string) => { const response = await callApi({ method: "GET", path }); return response.ok && isData(response.data) ? response.data : undefined; };
  if (kind === "order") { const data = await read(`/api/orders/${encodeURIComponent(id)}`); return isData(data?.order) ? data.order : undefined; }
  if (kind === "client") { const data = await read(`/api/clients/${encodeURIComponent(id)}`); return isData(data?.client) ? data.client : undefined; }
  const list = (await read(`/api/${kind}s`))?.[`${kind}s`];
  return Array.isArray(list) ? list.filter(isData).find((item) => String(item.id) === id) : undefined;
}

/** Nunca se guarda un secreto y nada crece sin límite. */
function safe(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => safe(item, depth + 1));
  if (isData(value)) {
    if (depth > 4) return "…";
    return Object.fromEntries(Object.entries(value).slice(0, 40).map(([key, item]) => [key, /password|secret|token|contrase/i.test(key) ? "…" : safe(item, depth + 1)]));
  }
  return typeof value === "string" ? value.slice(0, 500) : value;
}

function findOrderId(data: unknown): string | undefined {
  if (!isData(data)) return undefined;
  for (const key of ["shipment", "allocation", "run", "line", "batch"]) if (isData(data[key]) && data[key].orderId) return String(data[key].orderId);
  return data.orderId ? String(data.orderId) : undefined;
}

export type PendingChange = { rule?: Rule; body: Data; before?: Data; method: string; pathname: string };

/** Antes de ejecutar: guarda lo enviado y cómo estaba lo que se va a tocar (después de borrarlo ya no hay nombre). */
export async function prepareChange(request: Request, pathname: string): Promise<PendingChange> {
  const found = findRule(request.method, pathname);
  let body: Data = {};
  if (request.headers.get("content-type")?.includes("application/json")) {
    const parsed: unknown = await request.clone().json().catch(() => null);
    if (isData(parsed)) body = parsed;
  }
  const id = found?.path.exec(pathname)?.[1];
  const before = found?.entity && id ? await load(found.entity, decodeURIComponent(id)).catch(() => undefined) : undefined;
  return { rule: found, body, before, method: request.method, pathname };
}

export async function describeChange({ rule: found, body, before, method, pathname }: PendingChange, responseData: unknown) {
  const summary = !found ? `${method} ${pathname}` : typeof found.summary === "string" ? found.summary : found.summary(body);
  const result = isData(responseData) ? responseData : {};
  const changes: AuditChange[] = [];
  let label: string | null = null;

  if (found?.entity) {
    const kind = found.entity;
    const after = isData(result[kind]) ? result[kind] : undefined;
    const direct = new RegExp(`^/api/${kind}s(/[^/]+)?$`).test(pathname);
    label = entityLabel(kind, before ?? after) ?? entityLabel(kind, after);
    if (direct && method === "PATCH" && before && after) {
      const [old, now] = [flat(kind, before), flat(kind, after)];
      for (const key of new Set([...old.keys(), ...now.keys()])) {
        const [from, to] = [old.get(key) ?? "—", now.get(key) ?? "—"];
        if (from !== to) changes.push({ label: key, before: from, after: to });
      }
    } else if (direct && method === "POST" && after) {
      for (const [key, value] of flat(kind, after)) if (value !== "—") changes.push({ label: key, after: value });
    }
    if (kind === "order" && pathname === "/api/orders" && Array.isArray(after?.lines)) {
      changes.push({ label: "Productos", after: after.lines.filter(isData).map((line) => `${show(line.quantity)} × ${show(line.product)}`).join(", ").slice(0, 600) });
    }
  } else {
    const orderId = findOrderId(responseData) ?? (body.orderId ? String(body.orderId) : undefined);
    const productId = body.productId ? String(body.productId) : undefined;
    const order = orderId ? entityLabel("order", await load("order", orderId).catch(() => undefined)) : null;
    const product = productId ? entityLabel("product", await load("product", productId).catch(() => undefined)) : null;
    label = [order, product].filter(Boolean).join(" · ") || (isData(result.resource) && typeof result.resource.name === "string" ? result.resource.name : typeof body.name === "string" ? body.name : null);
  }

  if (!changes.length) {
    const skipped = found?.path.source.includes("logistics/config") || found?.path.source.includes("/updates") ? ["kind"] : [];
    for (const [key, value] of Object.entries(body)) {
      if (labels[key] && !skipped.includes(key) && !isData(value) && (!Array.isArray(value) || value.every((item) => typeof item !== "object"))) changes.push({ label: labels[key], after: show(value) });
    }
  }
  return { summary, entityLabel: label?.slice(0, 200) ?? null, changes: changes.slice(0, 40), request: safe(body), method, path: pathname };
}
