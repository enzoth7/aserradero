import { spawn, type ChildProcess } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

// Servidor propio con datos de ejemplo y acceso obligatorio; el resto de las pruebas corre sin usuario.
const port = Number(process.env.E2E_PORT || 3477) + 1;
const base = `http://127.0.0.1:${port}`;
const PASSWORD = "clave-de-prueba-navegador";
let server: ChildProcess;

test.beforeAll(async () => {
  server = spawn(process.execPath, ["--import", "tsx", "server/node.ts", "--serve-dist"], {
    env: { ...process.env, DATA_BACKEND: "memory", PORT: String(port), ACCESS_SECRET: "firma-de-prueba", ACCESS_TEST_USERS: `jony=${PASSWORD};administrativo=${PASSWORD}` },
    stdio: "ignore",
  });
  await expect.poll(async () => (await fetch(`${base}/api/session`).catch(() => null))?.status, { timeout: 20_000 }).toBe(200);
});
test.afterAll(() => { server?.kill(); });

async function enter(page: Page, user: string, password = PASSWORD) {
  await page.getByLabel("Usuario").fill(user);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
}

test("pide usuario, muestra quién entró y cierra la sesión", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/api/")) requests.push(new URL(request.url()).pathname); });
  await page.goto(`${base}/pedidos`);
  await expect(page.getByLabel("Usuario")).toBeFocused();
  expect(new Set(requests), "no se piden datos antes de ingresar").toEqual(new Set(["/api/session"]));

  await enter(page, "jony", "otra");
  await expect(page.getByText("Usuario o contraseña incorrectos.")).toBeVisible();
  await enter(page, "Jony");
  await expect(page).toHaveTitle(/Pedidos activos/);
  await expect(page.locator(".control-session")).toContainText("Jony");
  expect(await page.evaluate(() => document.cookie), "la página no puede leer la sesión").toBe("");

  await page.reload();
  await page.getByRole("button", { name: "Cerrar sesión" }).click();
  await expect(page.getByRole("heading", { name: "Ingresar" })).toBeVisible();
});

test("si la sesión deja de valer vuelve a pedir el ingreso", async ({ page }) => {
  await page.goto(base);
  await enter(page, "jony");
  await expect(page.locator(".home-metric")).toHaveCount(4);
  await page.context().clearCookies();
  await page.locator(".control-area-link[aria-label='Stock']").click({ position: { x: 20, y: 20 } });
  await expect(page.getByText("Tu sesión terminó. Volvé a ingresar.")).toBeVisible();
});

test("Logs aparece para Jony con lo que hizo cada uno y no para Administrativo", async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage();
  await other.goto(base);
  await enter(other, "administrativo");
  await expect(other.locator(".control-area-link[aria-label='Pedidos']")).toBeVisible();
  await other.locator(".control-area-link[aria-label='Configuración']").click({ position: { x: 20, y: 20 } });
  await expect(other).toHaveURL(/\/usuarios$/);
  await expect(other.locator(".control-section-links a")).toHaveText(["Usuarios"]);
  await expect(other.getByRole("heading", { name: "Mi cuenta" })).toBeVisible();
  await expect(other.locator(".users-table")).toHaveCount(0);
  const created = await other.evaluate(async () => (await fetch("/api/clients", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Cliente en Logs", address: "Ruta 1", department: "Canelones" }) })).status);
  expect(created).toBe(201);
  await other.goto(`${base}/logs`);
  await expect(other.locator(".logs-table")).toHaveCount(0);
  await expect(other.getByText("Tu usuario no puede ver los registros.")).toBeVisible();
  await other.context().close();

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base);
  await enter(page, "jony");
  await page.locator(".control-area-link[aria-label='Configuración']").click({ position: { x: 20, y: 20 } });
  await expect(page).toHaveURL(/\/logs$/);
  await expect(page.locator(".control-section-links a")).toHaveText(["Logs", "Usuarios"]);
  const row = page.locator(".logs-table tbody tr", { hasText: "Creó un cliente" });
  await expect(row).toContainText("Administrativo");
  await expect(row).toContainText("Cliente en Logs");
  await page.getByLabel("Tipo").selectOption("rechazados");
  await expect(page.locator(".log-kind.login_failed").first()).toBeVisible();
  await expect(page.locator(".log-kind.change")).toHaveCount(0);

  await page.getByLabel("Tipo").selectOption("");
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 850 });
    const layout = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll(".logs-surface *")].filter((element) => element.getClientRects().length && [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim()) && Number.parseFloat(getComputedStyle(element).fontSize) < 12).length }));
    expect(layout, `${width}px`).toEqual({ overflow: 0, small: 0 });
  }
});

test("desde Usuarios se crea, edita, deshabilita y habilita, y cada uno cambia lo suyo", async ({ page, browser }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/usuarios`);
  await enter(page, "jony");
  await page.getByRole("button", { name: "Nuevo usuario" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre").fill("Planta");
  await dialog.getByLabel("Contraseña nueva").fill("contraseña-planta");
  await dialog.getByLabel("Repetir contraseña").fill("otra-contraseña");
  await dialog.getByRole("button", { name: "Crear usuario" }).click();
  await expect(dialog.getByText("Las contraseñas no coinciden.")).toBeVisible();
  await dialog.getByLabel("Repetir contraseña").fill("contraseña-planta");
  await dialog.getByRole("button", { name: "Crear usuario" }).click();
  await expect(page.getByText("Usuario creado. Ingresa como «planta».")).toBeVisible();

  const planta = await (await browser.newContext()).newPage();
  await planta.goto(`${base}/usuarios`);
  await enter(planta, "planta", "contraseña-planta");
  await planta.getByLabel("Nombre").fill("Planta Sur");
  await planta.getByRole("button", { name: "Guardar nombre" }).click();
  await expect(planta.locator(".control-session")).toContainText("Planta Sur");
  await planta.getByLabel("Contraseña actual").fill("equivocada");
  await planta.getByLabel("Contraseña nueva").fill("contraseña-cambiada");
  await planta.getByLabel("Repetir contraseña").fill("contraseña-cambiada");
  await planta.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect(planta.getByText("La contraseña actual no es correcta.")).toBeVisible();
  await planta.getByLabel("Contraseña actual").fill("contraseña-planta");
  await planta.getByRole("button", { name: "Cambiar contraseña" }).click();
  await expect(planta.getByText("Contraseña actualizada. Se cerraron tus otras sesiones.")).toBeVisible();

  await page.reload();
  const row = page.locator(".users-table tbody tr", { hasText: "planta" });
  await expect(row).toContainText("Planta Sur");
  await row.getByRole("button", { name: "Deshabilitar Planta Sur" }).click();
  await page.getByRole("button", { name: "Deshabilitar", exact: true }).click();
  await expect(row).toContainText("Deshabilitado");
  await planta.reload();
  await expect(planta.getByRole("heading", { name: "Ingresar" })).toBeVisible();
  await enter(planta, "planta", "contraseña-cambiada");
  await expect(planta.getByText("Usuario o contraseña incorrectos.")).toBeVisible();
  await row.getByRole("button", { name: "Habilitar Planta Sur" }).click();
  await page.getByRole("button", { name: "Habilitar", exact: true }).click();
  await expect(row.locator(".status-badge")).toHaveText("Habilitado");
  await enter(planta, "planta", "contraseña-cambiada");
  await expect(planta.getByRole("heading", { name: "Mi cuenta" })).toBeVisible();
  await planta.context().close();

  // Nadie se deshabilita a sí mismo.
  await expect(page.getByRole("button", { name: /Deshabilitar Jony/ })).toHaveCount(0);
  for (const width of [1440, 1024, 768, 375]) {
    await page.setViewportSize({ width, height: 850 });
    const layout = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll(".users-page button, .users-page input:not([hidden])")].filter((element) => element.getClientRects().length && element.getBoundingClientRect().height < 43.5).map((element) => element.textContent) }));
    expect(layout, `${width}px`).toEqual({ overflow: 0, small: [] });
  }
});

test("el ingreso entra en un celular sin desbordes", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto(base);
  await expect(page.getByRole("button", { name: "Ingresar" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});
