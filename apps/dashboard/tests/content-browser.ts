import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { CreatorPresetSchema } from "@videomaker/schemas";
import { createContentServices } from "../src/server/projects/service";
const root = await mkdtemp(path.join(tmpdir(), "content-browser-proof-"));
const app = path.resolve(import.meta.dir, "..");
const repo = path.resolve(app, "../..");
const port = 8341;
let service: ReturnType<typeof spawn> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let logs = "";
try {
  await mkdir(path.join(root, "imports"));
  await mkdir(path.join(root, "presets"));
  await writeFile(
    path.join(root, "imports/manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      files: [],
    }),
  );
  const baseline = CreatorPresetSchema.parse(
    JSON.parse(await readFile(path.join(repo, "presets/leobar.json"), "utf8")),
  );
  const preset = CreatorPresetSchema.parse({
    ...baseline,
    id: "browser-proof",
    publishing: {
      ...baseline.publishing,
      profile: { id: "browser-proof-profile", name: "Offline browser proof" },
      targets: [
        {
          platform: "linkedin",
          accountId: "browser-proof-li",
          username: "Offline Author",
          constraints: { maxTextCharacters: 3000 },
        },
        {
          platform: "twitter",
          accountId: "browser-proof-x",
          username: "offline-proof",
          constraints: { maxTextCharacters: 280 },
        },
      ],
    },
  });
  await writeFile(
    path.join(root, "presets/browser-proof.json"),
    JSON.stringify(preset),
  );
  service = spawn(
    "bun",
    ["run", "dev", "--", "--port", String(port), "--strictPort"],
    {
      cwd: app,
      env: { ...process.env, VM_REPO_ROOT: root },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Fixture server failed: ${logs}`)),
      30000,
    );
    service!.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Fixture server exited ${code}: ${logs}`));
    });
    service!.stdout!.on("data", (chunk) => {
      logs += chunk.toString();
      if (logs.includes("ready in")) {
        clearTimeout(timer);
        resolve();
      }
    });
    service!.stderr!.on("data", (chunk) => {
      logs += chunk.toString();
    });
  });
  browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH ??
      "/home/leobar37/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://100.83.90.33:${port}/`);
  await page.getByRole("heading", { name: "Projects", exact: true }).waitFor();
  // Wait for the client query, not just the SSR heading, before interacting.
  await page
    .getByText(
      "No projects yet. Tell your agent what you want to create, or capture an idea above.",
      { exact: true },
    )
    .waitFor();
  const secure = await page.evaluate(() => isSecureContext);
  if (secure)
    throw new Error(
      "The Tailscale HTTP scenario unexpectedly runs as a secure context.",
    );
  await page.getByText("Capture a new idea", { exact: true }).click();
  await page
    .getByLabel("Your idea", { exact: true })
    .fill(
      "A coding harness is not the model. Choose your workflow deliberately.",
    );
  await page.getByRole("button", { name: "Save idea", exact: true }).click();
  await page.waitForURL(/\/projects\/idea-/, { timeout: 30000 });
  const projectId = new URL(page.url()).pathname.split("/").at(-1)!;
  await page
    .getByRole("heading", {
      name: "A coding harness is not the model. Choose your workflow deliberately.",
      exact: true,
    })
    .waitFor();
  if (await page.getByRole("button", { name: "Video", exact: true }).count())
    throw new Error("A simple idea was forced to have a video tab.");
  const api = createContentServices(root, {
    origin: async () => `http://100.83.90.33:${port}`,
  });
  await api.setProfile(projectId, "presets/browser-proof.json");
  await api.updateContext({
    projectId,
    brief: {
      thesis: "Model choice and workflow design are different decisions.",
      audience: "Developers choosing coding tools",
      tone: "Practical, first-person; no invented metrics",
    },
    decisions: ["This is an offline review fixture; never publish it."],
  });
  const image = await api.addImage({
    projectId,
    headline: "The harness is not the model",
    support: "Choose the workflow deliberately.",
    altText:
      "An editorial graphic distinguishing the coding harness from the model.",
    platforms: ["linkedin", "twitter"],
  });
  const revision = await api.saveDraft({
    projectId,
    pieceId: "network-adaptations",
    title: "Model and workflow",
    intent: "Adapt the same idea to different networks",
    citations: [{ kind: "idea", note: "From the captured idea" }],
    variants: {
      linkedin: {
        format: "post",
        hook: "Your model is only one part of the workflow.",
        text: "The harness shapes how tools, context and models work together.",
        callToAction: "What do you value most in a coding agent?",
        hashtags: ["SoftwareDevelopment"],
        imageAssetIds: [image.assetId],
      },
      twitter: {
        format: "thread",
        thread: [
          {
            text: "1/2 The harness is not the model.",
            imageAssetIds: [image.assetId],
          },
          {
            text: "2/2 Compare workflow control as well as model quality.",
            imageAssetIds: [],
          },
        ],
      },
    },
  });
  await page.reload();
  await page.getByRole("button", { name: "Content", exact: true }).click();
  await page.getByRole("button", { name: "LinkedIn", exact: true }).click();
  const preview = page.locator(".network-preview").first();
  await preview.getByRole("img").waitFor();
  await page.waitForFunction(() => {
    const image = document.querySelector(".network-preview img");
    return (
      image instanceof HTMLImageElement &&
      image.complete &&
      image.naturalWidth > 0
    );
  });
  const dimensions = await preview
    .getByRole("img")
    .evaluate((image) => ({
      width: image.naturalWidth,
      height: image.naturalHeight,
    }));
  if (dimensions.width !== 1200 || dimensions.height !== 627)
    throw new Error("LinkedIn does not show its actual adapted image.");
  await preview.getByRole("link", { name: "Open file", exact: true }).waitFor();
  await page.screenshot({
    path: "/tmp/content-project-review-desktop.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "X", exact: true }).click();
  const thread = page.locator(".network-preview").first();
  if ((await thread.locator("ol.thread-preview > li").count()) !== 2)
    throw new Error("The native thread order/items are missing.");
  await thread
    .getByText("1/2 The harness is not the model.", { exact: true })
    .waitFor();
  await thread
    .getByText("2/2 Compare workflow control as well as model quality.", {
      exact: true,
    })
    .waitFor();
  const prepared = await api.prepare({
    projectId,
    pieceId: "network-adaptations",
    revisionId: revision.revisionId,
    accountIds: ["browser-proof-li"],
  });
  if (prepared.state !== "prepared")
    throw new Error("Local preparation failed.");
  await page.reload();
  await page.getByText("Ready for final approval", { exact: true }).waitFor();
  const publish = page.getByRole("button", {
    name: "Publish approved content",
    exact: true,
  });
  if (await publish.isEnabled())
    throw new Error("Publish was enabled without explicit final approval.");
  await page
    .getByLabel("I approve this exact copy, media and selected accounts", {
      exact: true,
    })
    .check();
  if (!(await publish.isEnabled()))
    throw new Error(
      "Exact reviewed approval does not enable the explicit final action.",
    );
  // Never click Publish: fake account fixture must make no provider requests.
  await page
    .getByLabel("Feedback", { exact: true })
    .fill("Review the hook before publication.");
  await page
    .getByRole("button", { name: "Send feedback", exact: true })
    .click();
  await page
    .getByText("Review the hook before publication.", { exact: true })
    .waitFor();
  await page.getByRole("heading", { name: "Open (1)", exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Publish approved content", exact: true })
    .waitFor({ state: "detached" });
  if (
    await page
      .getByRole("button", { name: "Publish approved content", exact: true })
      .count()
  )
    throw new Error("Open feedback did not invalidate readiness.");
  const data = await api.workspace(projectId);
  const note = data.feedback.find(
    (item) => item.text === "Review the hook before publication.",
  );
  if (!note) throw new Error("Feedback was not persisted.");
  await page.setViewportSize({ width: 390, height: 844 });
  if (
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  )
    throw new Error("Content review overflows horizontally on mobile.");
  await page.screenshot({
    path: "/tmp/content-project-review-mobile.png",
    fullPage: true,
  });
  await page.goto(`http://100.83.90.33:${port}/`);
  await page.getByRole("heading", { name: "Projects", exact: true }).waitFor();
  await page.getByText("Model and workflow", { exact: true }).count();
  if (errors.length) throw new Error(`Browser errors: ${errors.join("; ")}`);
  console.log(
    JSON.stringify(
      {
        passed: true,
        nonSecureHttpIdeaCapture: true,
        textOnlyProject: true,
        networkSpecificImage: dimensions,
        orderedThread: true,
        preparedReviewSurvivesReload: true,
        explicitApproval: true,
        feedbackInvalidatesReadiness: true,
        mobileNoOverflow: true,
        realPublicationTriggered: false,
        browserErrors: errors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(logs.slice(-6000));
  throw error;
} finally {
  await browser?.close();
  service?.kill("SIGTERM");
  if (service)
    await new Promise<void>((resolve) => {
      service!.once("exit", () => resolve());
      setTimeout(resolve, 1500);
    });
  await rm(root, { recursive: true, force: true });
}
