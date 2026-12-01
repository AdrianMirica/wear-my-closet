import { expect, test } from "@playwright/test";

test("home route serves the application shell over HTTP", async ({
  request,
}) => {
  const response = await request.get("/");
  const html = await response.text();

  expect(response.status()).toBe(200);
  expect(response.url()).toMatch(/\/ro\/?$/);
  expect(response.headers()["content-type"]).toContain("text/html");
  expect(html).toMatch(/<html\b[^>]*\blang="ro"/);
  expect(html).toContain("<title>Wear My Closet</title>");
});
