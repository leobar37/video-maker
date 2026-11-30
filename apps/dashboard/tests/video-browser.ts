import { spawn, execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  copyFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { z } from "zod";
import { Sha256Schema } from "@videomaker/schemas";
const exec = promisify(execFile);
const root = await mkdtemp(path.join(tmpdir(), "video-browser-proof-"));
const app = path.resolve(import.meta.dir, "..");
const repo = path.resolve(app, "../..");
const port = 8327;
let service: ReturnType<typeof spawn> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let serverLog = "";
try {
  await mkdir(path.join(root, "imports/mac/Movies"), { recursive: true });
  await mkdir(path.join(root, "presets"));
  const file = "imports/mac/Movies/recovery-fixture.mp4";
  await exec("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    "-n",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=30:duration=8",
    "-f",
    "lavfi",
    "-i",
    "aevalsrc=if(between(t\\,2\\,4)\\,0\\,0.5*sin(2*PI*440*t)):s=48000:d=8",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    path.join(root, file),
  ]);
  const bytes = (await readFile(path.join(root, file))).length;
  await writeFile(
    path.join(root, "imports/manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      files: [
        {
          target: "mac",
          root: "Movies",
          relPath: "recovery-fixture.mp4",
          localPath: file,
          bytes,
          mtimeMs: 0,
          importedAt: new Date().toISOString(),
          durationSec: 8,
          width: 320,
          height: 180,
        },
      ],
    }),
  );
  await copyFile(
    path.join(repo, "presets/leobar.json"),
    path.join(root, "presets/leobar.json"),
  );
  await copyFile(
    path.join(repo, "presets/leobar-wide.json"),
    path.join(root, "presets/leobar-wide.json"),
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
      () => reject(new Error(`Fixture server failed to start: ${serverLog}`)),
      30000,
    );
    service!.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Fixture server exited ${code}: ${serverLog}`));
    });
    service!.stdout!.on("data", (chunk) => {
      serverLog += chunk.toString();
      if (serverLog.includes("ready in")) {
        clearTimeout(timer);
        resolve();
      }
    });
    service!.stderr!.on("data", (chunk) => {
      serverLog += chunk.toString();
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
    viewport: { width: 1440, height: 1000 },
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.getByText("Unassigned recordings (1)", { exact: true }).click();
  await page.getByText("Open editor →").click();
  await page.waitForSelector("video");
  await page.waitForFunction(
    () => document.querySelector("video")!.readyState >= 2,
  );
  await page.locator("video").evaluate(async (video) => {
    video.muted = true;
    await video.play();
  });
  await page.waitForFunction(
    () => document.querySelector("video")!.currentTime > 0.25,
  );
  await page.locator("video").evaluate((video) => video.pause());
  if (await page.getByRole("button", { name: /^3\s*Clips$/ }).isEnabled())
    throw new Error("Clips were unlocked before clean-edit approval.");
  await page
    .getByRole("button", { name: "Start editing", exact: true })
    .click();
  await page.getByText("Advanced editing", { exact: true }).click();
  await page.getByRole("button", { name: "Find pauses", exact: true }).click();
  await page
    .getByRole("button", { name: "Remove this range", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Remove this range", exact: true })
    .click();
  await page.getByRole("button", { name: "Preview cuts", exact: true }).click();
  await page.getByText("Unsaved cut preview", { exact: true }).waitFor();
  if (await page.locator('track[kind="subtitles"]').count())
    throw new Error("Subtitles were injected into cut-only editing.");
  await page.screenshot({
    path: "/tmp/video-recovery-preview-proof.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "Export clean video", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Clean full-length video", exact: true })
    .waitFor({ timeout: 90000 });
  await page
    .getByRole("button", { name: "Clean full-length video", exact: true })
    .click();
  await page.waitForFunction(
    () => document.querySelector("video")!.readyState >= 2,
  );
  const duration = await page
    .locator("video")
    .evaluate((video) => video.duration);
  if (!(duration < 8 && duration > 6))
    throw new Error(`Unexpected clean-file duration: ${duration}`);
  await page
    .getByRole("button", { name: "Approve this edit", exact: true })
    .click();
  await page.getByText("Edit approved", { exact: true }).waitFor();
  await page.getByRole("button", { name: /^3\s*Clips$/ }).click();
  await page.getByText("Advanced editing", { exact: true }).click();
  await page.getByLabel("Start (edited seconds)").fill("1");
  await page.getByLabel("End (edited seconds)").fill("3");
  await page.getByLabel("Clip title").fill("Browser-approved clean clip");
  await page.getByRole("button", { name: "Create clip", exact: true }).click();
  await page
    .getByRole("heading", { name: "Browser-approved clean clip", exact: true })
    .first()
    .waitFor({ timeout: 90000 });
  await page
    .getByRole("button")
    .filter({
      has: page.getByRole("heading", {
        name: "Browser-approved clean clip",
        exact: true,
      }),
    })
    .click();
  await page.waitForFunction(
    () => document.querySelector("video")!.readyState >= 2,
  );
  const clipDuration = await page
    .locator("video")
    .evaluate((video) => video.duration);
  if (Math.abs(clipDuration - 2) > 0.1)
    throw new Error(`Wrong edited-source clip duration: ${clipDuration}`);
  await page.reload();
  await page.waitForSelector("video");
  await page
    .getByRole("heading", { name: "Browser-approved clean clip", exact: true })
    .first()
    .waitFor();
  if (errors.length) throw new Error(`Browser errors: ${errors.join("; ")}`);
  const download = await page
    .getByRole("link", { name: "Download", exact: true })
    .getAttribute("href");
  if (
    !download ||
    !download.includes("100.") ||
    !download.includes(".mp4?download=1")
  )
    throw new Error("Missing direct Tailscale MP4 download.");
  const complete = await fetch(download);
  if (
    complete.status !== 200 ||
    !complete.headers.get("content-disposition")?.includes("attachment")
  )
    throw new Error(
      "Download did not stream the complete MP4 as an attachment.",
    );
  const downloaded = new Uint8Array(await complete.arrayBuffer());
  const workspace = z
    .object({
      ok: z.literal(true),
      data: z.object({ clips: z.array(z.object({ sha256: Sha256Schema })) }),
    })
    .parse(
      await (
        await fetch(
          `http://127.0.0.1:${port}/api/agent/status?projectId=recovery-fixture`,
        )
      ).json(),
    );
  const clip = workspace.data.clips[0];
  if (!clip)
    throw new Error("No generated clip was returned by the agent API.");
  const { sha256Hex } = await import("@videomaker/core");
  if (sha256Hex(downloaded) !== clip.sha256)
    throw new Error("Downloaded MP4 differs from verified output.");
  const size = await page.locator("video").evaluate((video) => ({
    height: video.getBoundingClientRect().height,
    width: video.getBoundingClientRect().width,
    windowHeight: window.innerHeight,
  }));
  if (size.height > size.windowHeight * 0.51)
    throw new Error("Player is not compact.");
  await page.setViewportSize({ width: 390, height: 844 });
  if (
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  )
    throw new Error("Mobile review overflows horizontally.");
  console.log(
    JSON.stringify(
      {
        passed: true,
        sourcePlayback: true,
        cleanDuration: duration,
        clipDuration,
        refreshPreservesJobAndMedia: true,
        noSubtitleTrack: true,
        completeDownloadMatchesHash: true,
        compactPlayer: size,
        mobileNoOverflow: true,
        browserErrors: errors,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(serverLog.slice(-8000));
  throw error;
} finally {
  await browser?.close();
  service?.kill("SIGTERM");
  if (service)
    await new Promise<void>((resolve) => {
      service!.once("exit", () => resolve());
      setTimeout(() => resolve(), 1500);
    });
  await rm(root, { recursive: true, force: true });
}
