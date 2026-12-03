import { getClients, getProducts, getProviders, getStockMovements } from "../../store";

/** Todos los movimientos de stock, del más reciente al más antiguo, para la vista en tabla. */
export async function GET(request: Request) {
  try {
    const query = new URL(request.url).searchParams;
    const from = query.get("desde") ?? "";
    const to = query.get("hasta") ?? "";
    if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from) || to && !/^\d{4}-\d{2}-\d{2}$/.test(to))
      return Response.json({ error: "Las fechas deben tener el formato AAAA-MM-DD." }, { status: 400 });
    const [movements, products, clients, providers] = await Promise.all([getStockMovements(), getProducts(), getClients(), getProviders({ includeRetired: true })]);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Montevideo" });
    const productMap = new Map(products.map((product) => [product.id, product]));
    const clientMap = new Map(clients.map((client) => [client.id, client.name]));
    const providerMap = new Map(providers.map((provider) => [provider.id, provider.name]));
    const rows = movements
      .filter((movement) => { const date = day.format(new Date(movement.performedAt)); return (!from || date >= from) && (!to || date <= to); })
      .sort((a, b) => b.performedAt.localeCompare(a.performedAt) || String(b.id).localeCompare(String(a.id), "es", { numeric: true }))
      .map((movement) => {
        const product = productMap.get(movement.productId);
        return { ...movement, productName: product?.stockName ?? ([product?.kind, product?.measure].filter(Boolean).join(" ") || movement.productId), productCode: product?.code,
          clientName: movement.clientId ? clientMap.get(movement.clientId) : undefined,
          providerName: movement.providerId ? providerMap.get(movement.providerId) : undefined };
      });
    return Response.json({ movements: rows });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "No se pudieron cargar los movimientos." }, { status: 500 });
  }
}
