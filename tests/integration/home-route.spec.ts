import { expect, test } from "@playwright/test";

test("home route serves the application shell over HTTP", async ({
  request,
}) => {
  const response = await request.get("/");

  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toContain("text/html");
  expect(await response.text()).toContain("<title>Wear My Closet</title>");
});
