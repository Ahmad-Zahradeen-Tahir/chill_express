import { expect, test } from "@playwright/test";
import { addSimple, checkout, chooseBranch, openStaffOrder, simulatePay, staffLogin } from "./helpers";

test("Baga Road takes orders, and only its own staff can handle them", async ({ browser }) => {
  const customer = await (await browser.newContext()).newPage();
  await chooseBranch(customer, "Baga Road");
  await addSimple(customer, "Soda");
  await checkout(customer, { type: "DELIVERY" });
  const ref = await simulatePay(customer, "success");
  expect(ref).toMatch(/^CE-BR-/);

  const cashier = await (await browser.newContext()).newPage();
  await staffLogin(cashier, "baga.cashier@demo.chillexpress.local");
  await openStaffOrder(cashier, ref);
  const orderUrl = cashier.url();

  // Another branch's cashier gets neither the order nor a search result for it.
  const other = await (await browser.newContext()).newPage();
  await staffLogin(other, "gombole.cashier@demo.chillexpress.local");
  await other.goto(`/staff/orders?q=${ref}&from=`);
  await expect(other.getByText("No orders match these filters.")).toBeVisible();
  await other.goto(orderUrl);
  await expect(other.getByRole("heading", { name: ref })).toHaveCount(0);

  // A new-order popup may cover the page for a cashier; close any first.
  const okay = cashier.getByRole("button", { name: "Okay" });
  await cashier.addLocatorHandler(okay, () => okay.click());
  await cashier.getByRole("button", { name: "Approve" }).click();
  await expect(cashier.getByRole("button", { name: "Start preparing" })).toBeVisible();
  await customer.reload();
  await expect(customer.getByText("Confirmed").first()).toBeVisible();
});

test("only company-wide administrators can add a branch, and names and codes must be unique", async ({ browser }) => {
  const ceo = await (await browser.newContext()).newPage();
  await staffLogin(ceo, "ceo@demo.chillexpress.local");
  await ceo.goto("/admin/branches");
  const form = ceo.locator("form").filter({ has: ceo.getByRole("button", { name: "Add branch" }) });
  for (const [name, code] of [["Baga Road", "ZZ"], ["Another Road", "BR"]]) {
    await form.getByLabel("Branch name").fill(name);
    await form.getByLabel("Order code").fill(code);
    await form.getByLabel("Delivery fee").fill("2000");
    const saved = ceo.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/admin/branches"));
    await form.getByRole("button", { name: "Add branch" }).click();
    await saved;
    await expect(form.getByText("A branch with this name or order code already exists")).toBeVisible();
  }

  const mgr = await (await browser.newContext()).newPage();
  await staffLogin(mgr, "baga.manager@demo.chillexpress.local");
  await mgr.goto("/admin/branches");
  await mgr.waitForURL(/\/staff\?denied=/);
});
