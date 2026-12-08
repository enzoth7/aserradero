"use client";

import { Check, Info, Plus, Search, X } from "lucide-react";
import { useCallback, useState } from "react";
import { TREATMENT_LEVEL, type ProductLevel } from "../classification";
import type { Product } from "../data";
import { productLabel } from "../master-data";

const number = new Intl.NumberFormat("es-UY", { maximumFractionDigits: 1 });

/** Texto sin mayúsculas ni tildes, con las medidas también juntas («120 x 100» → «120x100»). */
const plainText = (value: string) => value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLocaleLowerCase("es");
function searchText(values: Array<string | number | undefined | null>) {
  const text = plainText(values.filter((value) => value !== undefined && value !== null && value !== "").join(" "));
  return `${text} ${text.replace(/\s*x\s*/g, "x")}`;
}
/** Formas en que se escribe o se dicta cada tipo de producto. */
const wordAliases: Record<string, string> = { palet: "pallet", palets: "pallet", palette: "pallet", palettes: "pallet", paleta: "pallet", paletas: "pallet", pallets: "pallet", bines: "bin", bins: "bin", parrillas: "parrilla" };
const searchWords = (query: string) => plainText(query).replace(/[·,;/]+/g, " ").split(/\s+/).filter(Boolean).map((word) => wordAliases[word] ?? word);
/** Cada palabra tiene que aparecer en el producto, en cualquier orden. Tolera plurales y «palette». */
const matchesWords = (text: string, words: string[]) => words.every((word) => text.includes(word) || [word.replace(/es$/, ""), word.replace(/s$/, ""), word.replace(/e$/, "")].some((stem) => stem.length >= 3 && stem !== word && text.includes(stem)));

const kindFilterLabels: Record<string, string> = { Pallet: "Pallet", Bin: "Bin", Piso: "Parrilla" };

/** Variante: todo lo que describe al producto después de tipo, medida y modelo (taco, corte, terminación…). El tratamiento habitual no: el HT no es parte del producto. */
function productVariant(product: Product, levels: ProductLevel[]) {
  const attributes = product.attributes ?? {};
  const skip = (id: string) => id === "medida" || id === "modelo" || id === TREATMENT_LEVEL;
  const ordered = levels.map((level) => level.id).filter((id) => !skip(id));
  const rest = Object.keys(attributes).filter((id) => !skip(id) && !ordered.includes(id));
  return [...ordered, ...rest].map((id) => attributes[id]?.trim()).filter(Boolean).join(" · ") || "Estándar";
}

type StockProductPickerProps = {
  /** Catálogo entre el que se elige, ya ordenado. */
  products: Product[];
  levels: ProductLevel[];
  /** Ids agregados, en el orden en que se agregaron. */
  picked: string[];
  /** Unidades por producto agregado. */
  targets: Record<string, number>;
  onAdd: (product: Product) => void;
  onRemove: (id: string) => void;
  onTarget: (id: string, quantity: number) => void;
  title: string;
  /** Rótulo de la cantidad de cada fila («A producir», «Cantidad»…). */
  quantityLabel: string;
  idPrefix: string;
};

/** Buscador de productos con filtros en cascada (tipo, medida, modelo, variante) y lista de agregados con su cantidad. */
export default function StockProductPicker({ products, levels, picked, targets, onAdd, onRemove, onTarget, title, quantityLabel, idPrefix }: StockProductPickerProps) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [measure, setMeasure] = useState("");
  const [model, setModel] = useState("");
  const [variant, setVariant] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);

  const variantOf = useCallback((product: Product) => productVariant(product, levels), [levels]);
  const byKind = products.filter((product) => !kind || product.kind === kind);
  const byMeasure = byKind.filter((product) => !measure || (product.measure ?? "") === measure);
  const byModel = byMeasure.filter((product) => !model || (product.attributes?.modelo ?? "") === model);
  const byVariant = byModel.filter((product) => !variant || variantOf(product) === variant);
  const queryWords = searchWords(query);
  const suggestions = queryWords.length ? products.filter((product) => matchesWords(searchText([productLabel(product), product.code, product.measure, product.kind === "Piso" ? "Parrilla" : product.kind, ...Object.values(product.attributes ?? {})]), queryWords)).slice(0, 12) : [];
  // Con los cuatro filtros elegidos queda el producto exacto para agregar.
  const filterResult = variant ? byVariant : [];
  const distinct = (values: Array<string | undefined>) => [...new Set(values.filter((value): value is string => Boolean(value?.trim())))].sort((left, right) => left.localeCompare(right, "es", { numeric: true }));
  const kindOptions = distinct(products.map((product) => product.kind));
  const measureOptions = distinct(byKind.map((product) => product.measure));
  const modelOptions = distinct(byMeasure.map((product) => product.attributes?.modelo));
  const variantOptions = distinct(byModel.map(variantOf));

  const pickedProducts = picked.map((id) => products.find((product) => product.id === id)).filter((product): product is Product => Boolean(product));
  const total = pickedProducts.reduce((sum, product) => sum + (targets[product.id] ?? 0), 0);
  const add = (product: Product) => { onAdd(product); setQuery(""); setSearchOpen(false); setHighlight(0); setVariant(""); };
  const clearFilters = () => { setKind(""); setMeasure(""); setModel(""); setVariant(""); };
  const titleId = `${idPrefix}-products-title`;
  const listId = `${idPrefix}-suggestions`;

  return <section className="wizard-section stock-product-picker" aria-labelledby={titleId}>
    <header><div><h3 id={titleId}>{title}</h3></div>{pickedProducts.length > 0 && <span className="stock-picker-count">{pickedProducts.length} {pickedProducts.length === 1 ? "agregado" : "agregados"} · {number.format(total)} u.</span>}</header>
    <div className="stock-picker-search-wrap">
      <label className="search-field stock-picker-search"><Search size={16} aria-hidden="true" /><span className="sr-only">Buscar producto</span><input type="search" role="combobox" aria-expanded={searchOpen && suggestions.length > 0} aria-controls={listId} aria-autocomplete="list" value={query} placeholder="Buscar por código, nombre o medida" onFocus={() => setSearchOpen(true)} onBlur={() => window.setTimeout(() => setSearchOpen(false), 150)} onChange={(event) => { setQuery(event.target.value); setSearchOpen(true); setHighlight(0); }} onKeyDown={(event) => {
        if (event.key === "ArrowDown") { event.preventDefault(); setHighlight((current) => Math.min(current + 1, suggestions.length - 1)); }
        else if (event.key === "ArrowUp") { event.preventDefault(); setHighlight((current) => Math.max(current - 1, 0)); }
        else if (event.key === "Enter") { event.preventDefault(); if (suggestions[highlight]) add(suggestions[highlight]); }
        else if (event.key === "Escape") setSearchOpen(false);
      }} /></label>
      {searchOpen && queryWords.length > 0 && <ul id={listId} className="stock-picker-suggestions" role="listbox" aria-label="Productos encontrados">{suggestions.length ? suggestions.map((product, index) => { const added = picked.includes(product.id); return <li key={product.id} role="option" aria-selected={index === highlight}><button type="button" className={index === highlight ? "active" : ""} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setHighlight(index)} onClick={() => add(product)}><span>{productLabel(product)}</span><small>{added ? "Ya agregado" : `Código ${product.code || "—"}`}</small></button></li>; }) : <li className="stock-picker-empty">Ningún producto coincide.</li>}</ul>}
    </div>
    <div className="stock-picker-filters">
      <label>Tipo<select value={kind} onChange={(event) => { setKind(event.target.value); setMeasure(""); setModel(""); setVariant(""); }}><option value="">Todos</option>{kindOptions.map((value) => <option key={value} value={value}>{kindFilterLabels[value] ?? value}</option>)}</select></label>
      <label>Medida<select value={measure} onChange={(event) => { setMeasure(event.target.value); setModel(""); setVariant(""); }}><option value="">Todas</option>{measureOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      <label>Modelo<select value={model} onChange={(event) => { setModel(event.target.value); setVariant(""); }}><option value="">Todos</option>{modelOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      <label>Variante<select value={variant} onChange={(event) => setVariant(event.target.value)}><option value="">Elegir</option>{variantOptions.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
    </div>
    {filterResult.length > 0 && <div className="stock-picker-result">{filterResult.map((product) => { const added = picked.includes(product.id); return <div key={product.id} className={added ? "added" : ""}><span className="stock-picker-result-icon" aria-hidden="true">{added ? <Check size={18} /> : <Plus size={18} />}</span><span><small>{added ? "Ya está en la lista" : "Producto encontrado"}</small><strong>{productLabel(product)}</strong><small>Código {product.code || "—"}</small></span><button type="button" className="primary-button" disabled={added} onClick={() => add(product)}>{added ? "Agregado" : "Agregar producto"}</button></div>; })}</div>}
    {(kind || measure || model) && !variant && <div className="stock-picker-hint"><Info size={16} aria-hidden="true" /><span>{variantOptions.length ? `Elegí la variante para agregar el producto (${variantOptions.length} ${variantOptions.length === 1 ? "opción" : "opciones"}).` : "No hay productos con esos filtros."}</span><button type="button" className="secondary-button" onClick={clearFilters}>Limpiar filtros</button></div>}
    {pickedProducts.length > 0 ? <div className="stock-picker-list" aria-label="Productos agregados">{pickedProducts.map((product) => { const value = targets[product.id] ?? 0; return <div key={product.id} className={`order-product-row stock-picker-row ${value > 0 ? "selected" : ""}`}>
      <span><strong>{productLabel(product)}</strong><small>Código {product.code || "—"}</small></span>
      <label className="order-product-qty">{quantityLabel}<input type="number" min="0" step="1" inputMode="numeric" aria-label={`${quantityLabel} de ${productLabel(product)}`} value={value || ""} placeholder="0" onChange={(event) => onTarget(product.id, Math.max(Math.floor(Number(event.target.value) || 0), 0))} /></label>
      <button type="button" className="od-icon-button stock-picker-remove" aria-label={`Quitar ${productLabel(product)}`} title="Quitar" onClick={() => onRemove(product.id)}><X size={16} aria-hidden="true" /></button>
    </div>; })}</div> : <p className="sheet-placeholder">Buscá un producto o elegí Tipo, Medida, Modelo y Variante para agregarlo.</p>}
    {pickedProducts.some((product) => !(targets[product.id] > 0)) && <p className="wizard-note">Indicá cuántas unidades de cada producto agregado.</p>}
  </section>;
}
