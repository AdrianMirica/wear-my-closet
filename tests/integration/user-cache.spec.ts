import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { resolve } from "node:path";

test("browser IndexedDB isolates users and preserves unsent changes", async ({
  page,
}) => {
  const bundle = await build({
    entryPoints: [resolve("src/lib/cache/user-cache.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  await page.route("**/__test-user-cache.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: bundle.outputFiles[0].text,
    }),
  );
  await page.goto("/ro");

  const result = await page.evaluate(async () => {
    const url = "/__test-user-cache.js";
    const { openUserCache } = await import(url);
    const errors: string[] = [];
    const onError = (error: unknown) => errors.push(String(error));
    const alice = await openUserCache("browser-alice", onError);
    const bob = await openUserCache("browser-bob", onError);
    alice.queryClient.setQueryData(["items"], ["alice"]);
    bob.queryClient.setQueryData(["items"], ["bob"]);
    const queued = await bob.enqueue("favorite", { item: "bob" });
    await Promise.all([alice.flush(), bob.flush()]);
    await alice.clear({ discardPending: false });
    await bob.close();
    const restoredAlice = await openUserCache("browser-alice", onError);
    const restoredBob = await openUserCache("browser-bob", onError);
    const result = {
      alice: restoredAlice.queryClient.getQueryData(["items"]) ?? null,
      bob: restoredBob.queryClient.getQueryData(["items"]),
      pending: await restoredBob.pending(),
      queued,
      errors,
    };
    await restoredAlice.clear({ discardPending: false });
    await restoredBob.clear({ discardPending: true });
    return result;
  });

  expect(result.alice).toBeNull();
  expect(result.bob).toEqual(["bob"]);
  expect(result.pending).toEqual([result.queued]);
  expect(result.errors).toEqual([]);
});
