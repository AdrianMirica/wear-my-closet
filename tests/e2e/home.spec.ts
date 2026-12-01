import { expect, test } from "@playwright/test";

test("the default route renders the Romanian application shell", async ({
  page,
}) => {
  await page.goto("/");

  await expect(page).toHaveURL(/\/ro\/?$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "ro");
  await expect(
    page.getByRole("heading", {
      name: "Garderoba ta, organizată cu grijă.",
    }),
  ).toBeVisible();
});

test("the language switcher works with keyboard navigation", async ({
  page,
}) => {
  await page.goto("/ro");

  const englishLink = page.getByRole("link", {
    name: "Schimbă limba în Engleză",
  });

  for (let tab = 0; tab < 8; tab += 1) {
    if (
      await englishLink.evaluate(
        (element) => element === document.activeElement,
      )
    ) {
      break;
    }
    await page.keyboard.press("Tab");
  }

  await expect(englishLink).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(/\/en\/?$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(
    page.getByRole("heading", {
      name: "Your personal closet, thoughtfully organized.",
    }),
  ).toBeVisible();
});

test("the navigation fits a narrow mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/ro");

  await expect(page.getByRole("navigation", { name: "Limba" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
});
