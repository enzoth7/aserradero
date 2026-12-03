import { cancelStockProduction } from "../../store";

export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    return await cancelStockProduction(id) ? Response.json({ cancelled: true }) : Response.json({ error: "Producción no encontrada." }, { status: 404 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "No se pudo cancelar la producción para stock." }, { status: 400 });
  }
}
