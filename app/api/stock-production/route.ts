import { createStockProduction, createStockProductionPlan, getStockProductionAllocations } from "../store";

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const from = query.get("from") ?? undefined;
  const to = query.get("to") ?? undefined;
  if (from && !isoDate.test(from) || to && !isoDate.test(to)) return Response.json({ error: "Indique un rango de fechas válido." }, { status: 400 });
  try { return Response.json({ allocations: await getStockProductionAllocations(from, to) }); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "No se pudo cargar la producción para stock." }, { status: 500 }); }
}

export async function POST(request: Request) {
  try {
    const payload = await request.json() as Record<string, unknown>;
    if (Array.isArray(payload.allocations)) {
      const items = payload.allocations.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object").map((item) => ({
        productId: typeof item.productId === "string" ? item.productId : "",
        resourceId: typeof item.resourceId === "string" || typeof item.resourceId === "number" ? item.resourceId : "",
        plannedDate: typeof item.plannedDate === "string" ? item.plannedDate : "",
        plannedQuantity: typeof item.plannedQuantity === "number" ? item.plannedQuantity : Number(item.plannedQuantity),
      }));
      return Response.json({ allocations: await createStockProductionPlan(items, typeof payload.note === "string" ? payload.note : undefined) }, { status: 201 });
    }
    const allocations = await createStockProduction({
      productId: typeof payload.productId === "string" ? payload.productId : "",
      resourceId: typeof payload.resourceId === "string" || typeof payload.resourceId === "number" ? payload.resourceId : "",
      dates: Array.isArray(payload.dates) ? payload.dates.filter((date): date is string => typeof date === "string") : [],
      quantity: typeof payload.quantity === "number" ? payload.quantity : Number(payload.quantity),
      note: typeof payload.note === "string" ? payload.note : undefined,
    });
    return Response.json({ allocations }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "No se pudo planificar la producción para stock." }, { status: 400 });
  }
}
