/**
 * Permisos por área: qué pestañas ve cada usuario y en cuáles puede modificar.
 * Lo usan el servidor (que es quien de verdad frena los cambios) y la página (que oculta y avisa).
 */

export type PermissionArea = "pedidos" | "productos" | "produccion" | "stock" | "secadero" | "logistica";
/** `hidden`: la pestaña no aparece. `view`: la ve sin modificar. `edit`: la ve y la modifica. */
export type AreaLevel = "hidden" | "view" | "edit";
export type Permissions = Partial<Record<PermissionArea, AreaLevel>>;

export const permissionAreas: Array<{ id: PermissionArea; name: string; detail: string }> = [
  { id: "pedidos", name: "Pedidos", detail: "Pedidos activos, historial y novedades" },
  { id: "productos", name: "Productos", detail: "Catálogo, niveles, clientes y proveedores" },
  { id: "produccion", name: "Producción", detail: "Planificación, producción real, recursos y reglas" },
  { id: "stock", name: "Stock", detail: "Stock, entradas, ajustes y movimientos" },
  { id: "secadero", name: "Secadero", detail: "Programación, registro de HT y reglas" },
  { id: "logistica", name: "Logística", detail: "Viajes, transporte real, mapa y límites" },
];

export const levelLabels: Record<AreaLevel, string> = { hidden: "Oculta", view: "Ver", edit: "Editar" };

const isArea = (value: string): value is PermissionArea => permissionAreas.some((area) => area.id === value);
const isLevel = (value: unknown): value is AreaLevel => value === "hidden" || value === "view" || value === "edit";

/** Deja sólo áreas y niveles conocidos. Sin nada válido devuelve `undefined` (acceso según el tipo de usuario). */
export function cleanPermissions(value: unknown): Permissions | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>).filter((entry): entry is [PermissionArea, AreaLevel] => isArea(entry[0]) && isLevel(entry[1]));
  return entries.length ? Object.fromEntries(entries) as Permissions : undefined;
}

type Holder = { scope: "write" | "read"; canViewLogs: boolean; permissions?: Permissions | null };

/** Un administrador edita todo. Sin permisos guardados vale el tipo de usuario: operación edita, lectura sólo ve. */
export function levelFor(person: Holder | null | undefined, area: string): AreaLevel {
  if (!person) return "edit";
  if (person.canViewLogs) return "edit";
  if (!isArea(area)) return person.scope === "read" ? "view" : "edit";
  const stored = person.permissions?.[area];
  if (stored) return stored;
  return person.scope === "read" ? "view" : "edit";
}

/** Con permisos por área, el usuario es «de escritura» si edita al menos un área. */
export const scopeFor = (permissions: Permissions) => permissionAreas.some((area) => permissions[area.id] === "edit") ? "write" as const : "read" as const;

/** Completa las seis áreas, para mostrarlas y guardarlas. */
export const fullPermissions = (person: Holder): Record<PermissionArea, AreaLevel> =>
  Object.fromEntries(permissionAreas.map((area) => [area.id, levelFor({ ...person, canViewLogs: false }, area.id)])) as Record<PermissionArea, AreaLevel>;

/** Resumen corto para la tabla de usuarios. */
export function accessSummary(person: Holder) {
  if (person.canViewLogs) return "Administrador";
  const levels = fullPermissions(person);
  const editing = permissionAreas.filter((area) => levels[area.id] === "edit");
  if (editing.length === permissionAreas.length) return "Edita todo";
  if (!editing.length) return permissionAreas.some((area) => levels[area.id] === "hidden") ? "Solo lectura, con áreas ocultas" : "Solo lectura";
  return `Edita: ${editing.map((area) => area.name).join(", ")}`;
}

// ---- Qué área modifica cada pedido a la API ------------------------------------------------------------------
const writeAreas: Array<[RegExp, PermissionArea]> = [
  [/^\/api\/orders\/[^/]+\/(shipments|transport)$/, "logistica"],
  [/^\/api\/orders\/[^/]+\/production-plan$/, "produccion"],
  [/^\/api\/orders\/[^/]+\/drying$/, "secadero"],
  [/^\/api\/orders(\/|$)/, "pedidos"],
  [/^\/api\/order-lines\/[^/]+\/production-allocations$/, "produccion"],
  [/^\/api\/order-lines\/[^/]+$/, "pedidos"],
  [/^\/api\/(products|product-levels|clients|client-products|client-sites|client-product-assets|providers)(\/|$)/, "productos"],
  [/^\/api\/capacity\/(transport|trip-adjustments)$/, "logistica"],
  [/^\/api\/(capacity|production-allocations|stock-production)(\/|$)/, "produccion"],
  [/^\/api\/stock(\/|$)/, "stock"],
  [/^\/api\/treatment(\/|$)/, "secadero"],
  [/^\/api\/(logistics|shipments)(\/|$)/, "logistica"],
];

/** Rutas de capacidad que sirven a producción y al secadero: decide la operación del cuerpo. */
export const capacityByOperation = /^\/api\/capacity\/(adjustments|internal-production)$/;

export function areaForWrite(pathname: string, operation?: unknown): PermissionArea | undefined {
  if (capacityByOperation.test(pathname) && (operation === "ht" || operation === "marking" || operation === "treatment")) return "secadero";
  return writeAreas.find(([pattern]) => pattern.test(pathname))?.[1];
}

/** Área de cada página de la web, según la navegación (Inicio y Configuración no se restringen). */
export const pageArea = (areaId: string): PermissionArea | undefined => isArea(areaId) ? areaId : undefined;
