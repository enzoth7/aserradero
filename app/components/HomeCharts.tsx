import { memo, useState } from "react";
import { Area, AreaChart, Bar, BarChart, Cell, LabelList, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, CartesianGrid } from "recharts";
import { useReducedMotion } from "../motion";

export type DeliveryChartPoint = { date: string; label: string; count: number };
export type StockChartPoint = { label: string; count: number; color: string };
export type OrderStatusChartPoint = { label: string; count: number; color: string };

const axisStyle = { fill: "var(--muted)", fontSize: 12 };
const number = new Intl.NumberFormat("es-UY");
const tooltipProps = { wrapperClassName: "home-chart-tooltip", animationDuration: 160, separator: ": " } as const;

// Los gráficos van memorizados: un cambio ajeno a sus datos no reinicia el trazado.
export const DeliveryLineChart = memo(function DeliveryLineChart({ data }: { data: DeliveryChartPoint[] }) {
  const animate = !useReducedMotion();
  return <div className="home-chart-plot" role="img" aria-label={`Entregas previstas por día: ${data.map(({ label, count }) => `${label}, ${count}`).join("; ")}`}>
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 12, right: 16, bottom: 0, left: -12 }}>
        <defs>
          <linearGradient id="home-delivery-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--brand-yellow)" stopOpacity={0.38} />
            <stop offset="100%" stopColor="var(--brand-yellow)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--separator)" />
        <XAxis dataKey="label" tick={axisStyle} tickLine={false} axisLine={false} interval={0} />
        <YAxis allowDecimals={false} tick={axisStyle} tickLine={false} axisLine={false} width={34} domain={[0, (max: number) => Math.max(1, max)]} />
        <Tooltip {...tooltipProps} formatter={(value) => [`${value} ${Number(value) === 1 ? "pedido" : "pedidos"}`, "Entregas"]} cursor={{ stroke: "var(--line-strong)", strokeWidth: 1 }} />
        <Area type="monotone" dataKey="count" stroke="var(--chart-delivery)" strokeWidth={3} strokeLinecap="round" fill="url(#home-delivery-fill)" dot={{ r: 4, fill: "var(--brand-yellow)", stroke: "var(--brand-slate)", strokeWidth: 2, fillOpacity: 1 }} activeDot={{ r: 7, fill: "var(--brand-yellow)", stroke: "var(--brand-slate)", strokeWidth: 2, className: "home-chart-active-dot" }} isAnimationActive={animate} animationDuration={800} animationEasing="ease-out" />
      </AreaChart>
    </ResponsiveContainer>
  </div>;
});

export const StockBarsChart = memo(function StockBarsChart({ data }: { data: StockChartPoint[] }) {
  const animate = !useReducedMotion();
  return <div className="home-chart-plot home-stock-plot" role="img" aria-label={`Unidades de stock por estado: ${data.map(({ label, count }) => `${label}, ${count}`).join("; ")}`}>
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
        <XAxis type="number" hide domain={[0, (max: number) => Math.max(1, Math.ceil(max * 1.28))]} />
        <YAxis type="category" dataKey="label" width={128} tick={axisStyle} tickLine={false} axisLine={false} />
        <Tooltip {...tooltipProps} formatter={(value) => [`${number.format(Number(value))} unidades`, "Stock"]} cursor={false} />
        <Bar dataKey="count" radius={6} maxBarSize={26} background={{ fill: "var(--brand-gray)", radius: 6 }} isAnimationActive={animate} animationDuration={750} animationEasing="ease-out">
          {data.map(({ label, color }) => <Cell key={label} fill={color} />)}
          <LabelList dataKey="count" position="right" fill="var(--ink)" fontSize={12} fontWeight={650} formatter={(value) => number.format(Number(value))} />
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  </div>;
});

const StatusDonut = memo(function StatusDonut({ data, animate, onActive }: { data: OrderStatusChartPoint[]; animate: boolean; onActive: (index: number | null) => void }) {
  return <ResponsiveContainer width="100%" height="100%">
    <PieChart>
      <Pie data={data} dataKey="count" nameKey="label" innerRadius="64%" outerRadius="84%" startAngle={90} endAngle={-270} cornerRadius={data.length > 1 ? 5 : 0} paddingAngle={data.length > 1 ? 3 : 0} stroke="none" isAnimationActive={animate} animationBegin={0} animationDuration={800} animationEasing="ease-out" onMouseEnter={(_, index) => onActive(index)} onMouseLeave={() => onActive(null)}>
        {data.map(({ label, color }) => <Cell key={label} fill={color} />)}
      </Pie>
    </PieChart>
  </ResponsiveContainer>;
});

export function OrderStatusDonutChart({ data }: { data: OrderStatusChartPoint[] }) {
  const animate = !useReducedMotion();
  const [active, setActive] = useState<number | null>(null);
  const total = data.reduce((sum, item) => sum + item.count, 0);
  const focused = active === null ? undefined : data[active];
  return <div className="home-status-chart" data-active={focused ? active! + 1 : undefined}>
    <div className="home-status-plot" role="img" aria-label={`Pedidos activos por estado: ${data.map(({ label, count }) => `${label}, ${count}`).join("; ")}`}>
      <StatusDonut data={data} animate={animate} onActive={setActive} />
      <div className="home-status-total" key={focused?.label ?? "total"} aria-hidden="true"><strong>{focused?.count ?? total}</strong><small>{focused?.label ?? (total === 1 ? "activo" : "activos")}</small></div>
    </div>
    <ul className="home-status-legend">
      {data.map(({ label, count, color }, index) => <li key={label} data-current={active === index || undefined} onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)}><i style={{ backgroundColor: color }} aria-hidden="true" /><span>{label}</span><strong>{count}</strong></li>)}
    </ul>
  </div>;
}
