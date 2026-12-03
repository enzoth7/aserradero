import { useEffect } from "react";

type SortState = { index: number; direction: "asc" | "desc" };

const EMPTY = "(vacío)";
const text = (cell: Element | undefined) => {
  if (!cell) return EMPTY;
  const field = cell.querySelector<HTMLInputElement | HTMLSelectElement>("input, select");
  const raw = field && !(cell.textContent ?? "").trim() ? field.value : cell.textContent ?? "";
  return raw.replace(/\s+/g, " ").trim() || EMPTY;
};
const numeric = (value: string) => {
  const clean = value.replace(/\s*(u\.|kg|m3|%)$/i, "").replace(/^\+/, "").replace(/^[−–]/, "-");
  if (!/^-?\d[\d.,]*$/.test(clean)) return undefined;
  const parsed = Number(clean.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : undefined;
};
const compare = (a: string, b: string) => {
  const left = numeric(a); const right = numeric(b);
  if (left !== undefined && right !== undefined) return left - right;
  if (a === EMPTY) return 1;
  if (b === EMPTY) return -1;
  return a.localeCompare(b, "es", { numeric: true, sensitivity: "base" });
};

/**
 * Filtro de encabezado para las tablas que no traen uno propio: ordenar la columna
 * y elegir qué valores se muestran, marcando casillas. Sin barra de búsqueda.
 */
export default function NativeTableFilters() {
  useEffect(() => {
    const hidden = new WeakMap<HTMLTableElement, Map<number, Set<string>>>();
    const sorted = new WeakMap<HTMLTableElement, SortState>();
    let popup: HTMLDivElement | null = null;
    let trigger: HTMLButtonElement | null = null;
    let frame = 0;
    const observer = new MutationObserver(() => schedule());

    const close = () => { popup?.remove(); popup = null; trigger?.setAttribute("aria-expanded", "false"); trigger = null; };
    const applyRows = (table: HTMLTableElement) => {
      const body = table.tBodies[0];
      if (!body) return;
      const filters = hidden.get(table);
      const rows = Array.from(body.rows);
      for (const row of rows) {
        const matches = !filters || [...filters].every(([column, values]) => !values.size || !values.has(text(row.cells[column])));
        row.style.display = matches ? "" : "none";
      }
      const sort = sorted.get(table);
      if (!sort) return;
      const ordered = [...rows].sort((a, b) => {
        const result = compare(text(a.cells[sort.index]), text(b.cells[sort.index]));
        return sort.direction === "asc" ? result : -result;
      });
      if (ordered.every((row, index) => row === rows[index])) return;
      for (const row of ordered) body.append(row);
      // Reordenar no es un cambio de datos: se descartan esos avisos para no volver a escanear.
      observer.takeRecords();
    };
    const refreshTrigger = (table: HTMLTableElement, index: number, button: HTMLButtonElement) => {
      const filtered = Boolean(hidden.get(table)?.get(index)?.size);
      const sort = sorted.get(table);
      button.classList.toggle("active", filtered || sort?.index === index);
    };
    const open = (table: HTMLTableElement, index: number, button: HTMLButtonElement, label: string) => {
      if (trigger === button) { close(); return; }
      close();
      trigger = button;
      button.setAttribute("aria-expanded", "true");
      const rows = Array.from(table.tBodies[0]?.rows ?? []);
      const counts = new Map<string, number>();
      for (const row of rows) { const value = text(row.cells[index]); counts.set(value, (counts.get(value) ?? 0) + 1); }
      const values = [...counts.keys()].sort(compare);
      const isNumber = values.length > 0 && values.every((value) => value === EMPTY || numeric(value) !== undefined);
      const excluded = hidden.get(table)?.get(index) ?? new Set<string>();

      const panel = document.createElement("div");
      panel.className = "native-column-popover";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", `Filtrar por ${label}`);
      const heading = document.createElement("strong");
      heading.textContent = label;

      const sortGroup = document.createElement("div");
      sortGroup.className = "native-column-sort";
      const sortButton = (direction: "asc" | "desc", caption: string) => {
        const element = document.createElement("button");
        element.type = "button";
        element.textContent = caption;
        const current = sorted.get(table);
        element.setAttribute("aria-pressed", String(current?.index === index && current.direction === direction));
        element.addEventListener("click", () => {
          const active = sorted.get(table);
          if (active?.index === index && active.direction === direction) sorted.delete(table);
          else sorted.set(table, { index, direction });
          table.tHead?.querySelectorAll<HTMLButtonElement>(".native-column-filter-trigger").forEach((other) => refreshTrigger(table, Number(other.dataset.columnIndex), other));
          applyRows(table);
          close();
        });
        return element;
      };
      sortGroup.append(
        sortButton("asc", isNumber ? "Menor a mayor" : "A → Z"),
        sortButton("desc", isNumber ? "Mayor a menor" : "Z → A"),
      );

      const list = document.createElement("div");
      list.className = "native-column-values";
      list.setAttribute("role", "group");
      list.setAttribute("aria-label", `Valores de ${label}`);
      const boxes: HTMLInputElement[] = [];
      const allLabel = document.createElement("label");
      allLabel.className = "native-column-all";
      const all = document.createElement("input");
      all.type = "checkbox";
      const syncAll = () => {
        const checked = boxes.filter((box) => box.checked).length;
        all.checked = checked === boxes.length;
        all.indeterminate = checked > 0 && checked < boxes.length;
      };
      const commit = () => {
        const next = new Set(boxes.filter((box) => !box.checked).map((box) => box.value));
        const filters = hidden.get(table) ?? new Map<number, Set<string>>();
        if (next.size) filters.set(index, next); else filters.delete(index);
        hidden.set(table, filters);
        refreshTrigger(table, index, button);
        applyRows(table);
        syncAll();
      };
      all.addEventListener("change", () => { boxes.forEach((box) => { box.checked = all.checked; }); commit(); });
      allLabel.append(all, document.createTextNode("Seleccionar todo"));
      for (const value of values) {
        const option = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.value = value;
        box.checked = !excluded.has(value);
        box.addEventListener("change", commit);
        boxes.push(box);
        const caption = document.createElement("span");
        caption.textContent = value;
        const count = document.createElement("small");
        count.textContent = String(counts.get(value));
        option.append(box, caption, count);
        list.append(option);
      }
      syncAll();
      panel.append(heading, sortGroup, allLabel, list);
      document.body.append(panel);
      const rect = button.getBoundingClientRect();
      const height = Math.min(panel.offsetHeight, window.innerHeight - 16);
      panel.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 266))}px`;
      panel.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 8))}px`;
      popup = panel;
      sortGroup.querySelector("button")?.focus();
    };
    const scan = () => {
      frame = 0;
      for (const table of document.querySelectorAll<HTMLTableElement>("table:has(thead):has(tbody)")) {
        const header = table.tHead?.rows[table.tHead.rows.length - 1];
        if (!header) continue;
        for (const row of Array.from(table.tBodies[0]?.rows ?? [])) Array.from(row.cells).forEach((cell, index) => {
          const column = header.cells[index];
          const label = (column?.querySelector("input")?.value || column?.textContent || "").trim();
          if (label) cell.dataset.columnLabel = label;
        });
        if (table.dataset.columnFilters === "off") continue;
        Array.from(header.cells).forEach((th, index) => {
          if (table.classList.contains("levels-sheet") && th.classList.contains("row-number")) return;
          if (th.dataset.columnFilterReady || th.querySelector(".column-filter")) return;
          const label = (th.querySelector("input")?.value || th.textContent || "").trim();
          if (!label || /^(acción|acciones|detalle)$/i.test(label)) return;
          const button = document.createElement("button");
          button.type = "button";
          button.className = "native-column-filter-trigger";
          button.dataset.columnIndex = String(index);
          button.setAttribute("aria-label", `Ordenar o filtrar por ${label}`);
          button.setAttribute("aria-haspopup", "dialog");
          button.setAttribute("aria-expanded", "false");
          button.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
          button.addEventListener("click", () => open(table, index, button, label));
          const levelHeading = table.classList.contains("levels-sheet") ? th.querySelector(".level-head") : null;
          (levelHeading ?? th).append(button);
          th.dataset.columnFilterReady = "true";
        });
        applyRows(table);
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(scan); };
    observer.observe(document.getElementById("root")!, { subtree: true, childList: true });
    const outside = (event: MouseEvent) => { if (popup && !popup.contains(event.target as Node) && trigger !== event.target && !trigger?.contains(event.target as Node)) close(); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") close(); };
    const scroll = (event: Event) => { if (popup && popup.contains(event.target as Node)) return; close(); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", key);
    document.addEventListener("input", schedule);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", close);
    schedule();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); close(); document.querySelectorAll<HTMLTableCellElement>("th[data-column-filter-ready]").forEach((th) => { th.querySelector(".native-column-filter-trigger")?.remove(); delete th.dataset.columnFilterReady; }); document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", key); document.removeEventListener("input", schedule); window.removeEventListener("scroll", scroll, true); window.removeEventListener("resize", close); };
  }, []);
  return null;
}
