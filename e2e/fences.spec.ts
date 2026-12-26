import { expect, type Page, test } from "@playwright/test";
import { mockVault } from "./support/mock-vault";

/** #216: see, pause, clear and fence a site from Cultivate, with no Claude. */

const allowance = {
  id: "pass-allowance",
  kind: "pass-allowance",
  perMonth: 4,
  hours: 3,
};
const block = (id: string, host: string) => ({
  id,
  name: host,
  description: "Evenings are for playing music.",
  scope: { surface: "browser", domain: host, matches: [`*://${host}/*`] },
  mechanism: "access-block",
  fadeEligibility: "manual",
  outcome: {
    claim: "x",
    measure: { kind: "next_span_in", areaIds: [] },
    windowMs: 600_000,
  },
  serves: { cycleId: "none" },
  deliveryProbability: 1,
  primitives: [
    {
      kind: "schedule",
      window: { fromHour: 18, toHour: 23 },
      outsideWindow: "inactive",
      wraps: {
        kind: "cooldown",
        duration: { type: "standing" },
        unlockPath: { type: "out_of_band", note: "tomorrow" },
      },
    },
  ],
});

const fencesOnDisk = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { readFile(f: string): Record<string, never> }
    ).readFile("fences"),
  );

test("see, pause, clear and fence a site, inline", async ({ page }) => {
  await mockVault(page, {
    fences: { "pass-allowance": allowance, r1: block("r1", "reddit.com") },
  });
  await page.goto("/cultivate");
  const section = page.getByRole("region", { name: "Fences" });
  await section.getByRole("button", { name: /Fences/ }).click();

  const reddit = section.getByRole("listitem", { name: "reddit.com" });
  await expect(reddit).toContainText("18:00 to 23:00");
  await expect(reddit).toContainText("Evenings are for playing music.");
  await expect(reddit).toContainText("Nothing enforces this yet");
  await expect(section.getByRole("listitem")).toHaveCount(1); // not the allowance

  await reddit.getByRole("button", { name: "Pause" }).click();
  await expect(reddit).toContainText("Nothing holds it · Paused");
  expect((await fencesOnDisk(page)).r1).toMatchObject({
    defaultEnabled: false,
  });

  await section.getByLabel("Site").fill("youtube.com");
  await section.getByLabel("When").selectOption("hours");
  await section.getByLabel("From").selectOption("16");
  await section.getByLabel("To", { exact: true }).selectOption("23");
  await section.getByRole("button", { name: "Fence it" }).click();
  await expect(
    section.getByRole("listitem", { name: "youtube.com" }),
  ).toContainText("16:00 to 23:00");

  // Another writer adds one while the app is open.
  const now = await fencesOnDisk(page);
  await page.evaluate(
    (all) =>
      (
        window as unknown as { externalWrite(f: string, v: unknown): void }
      ).externalWrite("fences", all),
    { ...now, r2: block("r2", "x.com") } as Record<string, unknown>,
  );
  await expect(section.getByRole("listitem", { name: "x.com" })).toBeVisible();

  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

  await reddit.getByRole("button", { name: "Clear" }).click();
  await reddit.getByRole("button", { name: "Clear it" }).click();
  await expect(reddit).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(Object.keys(await fencesOnDisk(page)).sort()).toEqual([
    "pass-allowance",
    "r2",
    "watering:youtube.com:browser:youtube.com",
  ]);
});

test("the web build shows no fences", async ({ page }) => {
  await page.goto("/cultivate");
  await expect(
    page
      .getByRole("button", { name: "Harvest" })
      .or(page.getByRole("tab", { name: "Harvest" })),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Fences" })).toHaveCount(0);
});
