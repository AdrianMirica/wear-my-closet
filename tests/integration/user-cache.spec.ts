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

test("logout blocks stale cache writers in another tab", async ({
  context,
  page,
}) => {
  const bundle = await build({
    entryPoints: [resolve("src/lib/cache/user-cache.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  await context.route("**/__test-user-cache.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: bundle.outputFiles[0].text,
    }),
  );
  const other = await context.newPage();
  await Promise.all([page.goto("/ro"), other.goto("/ro")]);
  await Promise.all(
    [page, other].map((tab) =>
      tab.evaluate(async () => {
        const url = "/__test-user-cache.js";
        const { openUserCache } = await import(url);
        const cache = await openUserCache("browser-logout", () => {
          document.documentElement.dataset.cacheInvalidated = "true";
        });
        Object.assign(globalThis, { testCache: cache });
      }),
    ),
  );
  await other.evaluate(async () => {
    const cache = Reflect.get(globalThis, "testCache");
    cache.queryClient.setQueryData(["items"], ["private"]);
    await cache.flush();
    await cache.enqueue("favorite", { item: "unsynced" });
  });
  await page.evaluate(async () => {
    const cache = Reflect.get(globalThis, "testCache");
    await cache.clear({ discardPending: true, blockNewAccess: true });
  });
  await other.waitForFunction(
    () => document.documentElement.dataset.cacheInvalidated === "true",
  );
  const result = await other.evaluate(async () => {
    const cache = Reflect.get(globalThis, "testCache");
    let writeBlocked = false;
    try {
      await cache.enqueue("favorite", {});
    } catch {
      writeBlocked = true;
    }
    const url = "/__test-user-cache.js";
    const { openUserCache, resumeUserCache } = await import(url);
    let reopenBlocked = false;
    try {
      await openUserCache("browser-logout", () => {});
    } catch {
      reopenBlocked = true;
    }
    const value = cache.queryClient.getQueryData(["items"]) ?? null;
    await resumeUserCache("browser-logout");
    const reopened = await openUserCache("browser-logout", () => {});
    const pending = await reopened.pending();
    await reopened.clear({ discardPending: false });
    return { value, writeBlocked, reopenBlocked, pending };
  });
  expect(result).toEqual({
    value: null,
    writeBlocked: true,
    reopenBlocked: true,
    pending: [],
  });
  await other.close();
});
