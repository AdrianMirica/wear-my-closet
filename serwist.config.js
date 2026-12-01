const { spawnSync } = require("node:child_process");
const { serwist } = require("@serwist/next/config");

function getBuildRevision() {
  const environmentRevision =
    process.env.GITHUB_SHA ?? process.env.VERCEL_GIT_COMMIT_SHA;
  if (environmentRevision) {
    return environmentRevision;
  }

  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0 || !result.stdout.trim()) {
    throw new Error("Unable to determine the Git revision for the PWA shell.");
  }

  return result.stdout.trim();
}

const revision = getBuildRevision();

module.exports = serwist({
  swSrc: "src/sw.ts",
  swDest: "public/sw.js",
  precachePrerendered: false,
  additionalPrecacheEntries: [
    { url: "/ro", revision },
    { url: "/en", revision },
    { url: "/ro/offline", revision },
    { url: "/en/offline", revision },
  ],
});
