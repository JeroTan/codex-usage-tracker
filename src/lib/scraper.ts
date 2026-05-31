import * as cheerio from "cheerio";
import { chromium, type BrowserContext, type Page } from "playwright";
import {
  looksLikeAntiBotPage,
  looksLikeLoginPage,
  looksLikeUsagePayload,
  parseUsageJson,
  parseUsageText
} from "./parser";
import { getProfilePath } from "./store";
import type { Account, UsageSnapshot } from "./types";
import { LOGIN_URL, USAGE_URL } from "./types";

interface ScrapeOptions {
  mode: "login" | "refresh";
  visible?: boolean;
}

interface NetworkCandidate {
  url: string;
  text: string;
}

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const USAGE_READY_TIMEOUT_MS = 20 * 1000;
const WATCH_INSPECTION_TIMEOUT_MS = 5 * 60 * 1000;
const scrapeLocks = new Map<string, Promise<UsageSnapshot>>();
type BrowserPreference = "chrome" | "msedge" | "chromium";
type BrowserMode = "hidden" | "visible";

export async function fetchUsageForAccount(
  account: Account,
  options: ScrapeOptions
): Promise<UsageSnapshot> {
  const existing = scrapeLocks.get(account.id);
  if (existing) return browserBusySnapshot();

  const run = fetchUsageUnlocked(account, options);
  scrapeLocks.set(account.id, run);

  try {
    return await run;
  } finally {
    if (scrapeLocks.get(account.id) === run) scrapeLocks.delete(account.id);
  }
}

async function fetchUsageUnlocked(
  account: Account,
  options: ScrapeOptions
): Promise<UsageSnapshot> {
  const browserMode = options.mode === "login" || options.visible ? "visible" : "hidden";
  return scrapeOnce(account, options, browserMode);
}

async function scrapeOnce(
  account: Account,
  options: ScrapeOptions,
  browserMode: BrowserMode
): Promise<UsageSnapshot> {
  const candidates: NetworkCandidate[] = [];
  const captureTasks: Promise<void>[] = [];
  const profilePath = getProfilePath(account.id);
  const viewport = { width: 900, height: 760 };

  let context: BrowserContext | undefined;
  let page: Page | undefined;
  try {
    context = await launchBrowser(profilePath, browserMode, viewport);

    page = context.pages()[0] ?? (await context.newPage());
    await page.bringToFront().catch(() => undefined);
    captureUsageResponses(page, candidates, captureTasks);

    await page.goto(options.mode === "login" ? LOGIN_URL : USAGE_URL, {
      waitUntil: "domcontentloaded",
      timeout: 60_000
    });
    await page.bringToFront().catch(() => undefined);

    if (options.mode === "login") {
      await waitForLogin(page);
    }

    if (options.mode === "login") {
      await page.goto(USAGE_URL, { waitUntil: "domcontentloaded", timeout: 60_000 });
    }

    await waitForUsageContent(page, options.mode);
    if (await waitPastAntiBotChallenge(page, browserMode)) {
      await waitForUsageContent(page, options.mode);
    }

    if (await isLoginPage(page)) {
      return needsLoginSnapshot();
    }

    const bodyText = await readBodyText(page);
    const domSnapshot = parseUsageText(bodyText, "dom");
    if (domSnapshot.status === "ok") {
      return await holdVisibleBrowserForInspection(page, options, domSnapshot);
    }

    await Promise.allSettled(captureTasks);
    const networkSnapshot = bestNetworkSnapshot(candidates);
    if (networkSnapshot) {
      return await holdVisibleBrowserForInspection(page, options, networkSnapshot);
    }

    return await holdVisibleBrowserForInspection(page, options, domSnapshot);
  } catch (error) {
    const snapshot: UsageSnapshot = {
      tier: "unknown",
      windows: [],
      fetchedAt: new Date().toISOString(),
      status: "error",
      source: "dom",
      error: friendlyScrapeError(error)
    };
    return page ? await holdVisibleBrowserForInspection(page, options, snapshot) : snapshot;
  } finally {
    await context?.close().catch(() => undefined);
  }
}

async function holdVisibleBrowserForInspection(
  page: Page,
  options: ScrapeOptions,
  snapshot: UsageSnapshot
) {
  if (!options.visible || page.isClosed()) return snapshot;

  await page.bringToFront().catch(() => undefined);
  const deadline = Date.now() + WATCH_INSPECTION_TIMEOUT_MS;

  while (Date.now() < deadline && !page.isClosed()) {
    await page.waitForTimeout(1000).catch(() => undefined);
  }

  return snapshot;
}

function captureUsageResponses(
  page: Page,
  candidates: NetworkCandidate[],
  captureTasks: Promise<void>[]
) {
  page.on("response", (response) => {
    const task = (async () => {
      const url = response.url();
      if (!isChatGptUrl(url)) return;

      const contentType = response.headers()["content-type"] ?? "";
      if (!contentType.includes("json") && !contentType.includes("text")) return;

      const text = await response.text().catch(() => "");
      if (!looksLikeUsagePayload(text)) return;
      candidates.push({ url, text });
    })();
    captureTasks.push(task);
  });
}

function bestNetworkSnapshot(candidates: NetworkCandidate[]) {
  const snapshots = candidates
    .map((candidate) => {
      const parsed = parseMaybeJson(candidate.text);
      const snapshot =
        parsed === undefined
          ? parseUsageText(candidate.text, "network")
          : parseUsageJson(parsed, "network");
      return { ...snapshot, rawText: candidate.text };
    })
    .filter((snapshot) => snapshot.status === "ok");

  return snapshots.sort((a, b) => scoreSnapshot(b) - scoreSnapshot(a))[0];
}

function scoreSnapshot(snapshot: UsageSnapshot) {
  return snapshot.windows.reduce((score, window) => {
    return (
      score +
      (window.kind === "five_hour" || window.kind === "weekly" ? 5 : 0) +
      (window.kind === "credits" ? 2 : 0) +
      (window.percentRemaining === undefined ? 0 : 4) +
      (window.remaining === undefined ? 0 : 2) +
      (window.limit === undefined ? 0 : 1)
    );
  }, snapshot.planName ? 2 : 0);
}

async function waitForLogin(page: Page) {
  const deadline = Date.now() + LOGIN_TIMEOUT_MS;

  while (Date.now() < deadline) {
    await page.waitForTimeout(1000);
    if (await isAuthenticatedChatGptPage(page)) return;
  }

  throw new Error("Timed out waiting for ChatGPT login.");
}

async function isAuthenticatedChatGptPage(page: Page) {
  if (isChatGptUrl(page.url()) === false) return false;
  if (isChatGptAuthUrl(page.url())) return false;

  const text = await page
    .locator("body")
    .innerText({ timeout: 3000 })
    .catch(() => "");

  if (looksLikeAntiBotPage(text) || looksLikeLoginPage(text)) return false;
  if (await hasChatGptSessionCookie(page)) return true;
  return /new chat|message chatgpt|chatgpt can make mistakes|upgrade plan|projects/i.test(text);
}

async function hasChatGptSessionCookie(page: Page) {
  const cookies = await page.context().cookies("https://chatgpt.com").catch(() => []);
  return cookies.some((cookie) => {
    if (/csrf|callback|state|nonce/i.test(cookie.name)) return false;
    return /session|auth|access/i.test(cookie.name) && cookie.expires !== 0;
  });
}

function isChatGptAuthUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.pathname.startsWith("/auth");
  } catch {
    return true;
  }
}

async function waitForUsageContent(page: Page, mode: ScrapeOptions["mode"]) {
  const timeout = mode === "login" ? 60_000 : USAGE_READY_TIMEOUT_MS;
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const text = await page
      .locator("body")
      .innerText({ timeout: 2500 })
      .catch(() => "");
    const snapshot = parseUsageText(text, "dom");

    if (
      snapshot.status === "ok" ||
      looksLikeLoginPage(text) ||
      looksLikeAntiBotPage(text)
    ) {
      await page.waitForTimeout(mode === "login" ? 1200 : 500);
      return;
    }

    await page.waitForTimeout(500);
  }
}

async function waitPastAntiBotChallenge(page: Page, browserMode: BrowserMode) {
  const deadline = Date.now() + (browserMode === "visible" ? 120_000 : 8_000);

  while (Date.now() < deadline) {
    const text = await page
      .locator("body")
      .innerText({ timeout: 3000 })
      .catch(() => "");
    const html = await page.content().catch(() => "");
    if (!looksLikeAntiBotPage(`${text}\n${html}`)) return true;
    await page.waitForTimeout(1500);
  }

  return false;
}

async function isLoginPage(page: Page) {
  const url = page.url().toLowerCase();
  if (url.includes("auth.openai.com") || url.includes("/auth/login")) return true;

  const text = await page
    .locator("body")
    .innerText({ timeout: 3000 })
    .catch(() => "");

  return looksLikeLoginPage(text);
}

async function readBodyText(page: Page) {
  const bodyText = await page
    .locator("body")
    .innerText({ timeout: 5000 })
    .catch(() => "");
  const html = await page.content().catch(() => "");
  const cheerioText = html ? extractVisibleHtmlText(html) : "";
  const metadataText = html ? extractSafeHtmlMetadata(html) : "";
  const profileText = await readProfileMenuText(page);
  const pageText = bodyText.trim() || cheerioText;
  return [pageText, profileText, metadataText].filter(Boolean).join("\n");
}

function extractVisibleHtmlText(html: string) {
  const $ = cheerio.load(html);
  $("script, style, noscript, svg, template").remove();
  $("br, p, div, section, article, li, h1, h2, h3, h4, h5, h6, button, a, span").append(" ");
  return $("body").text();
}

function extractSafeHtmlMetadata(html: string) {
  const chunks = new Set<string>();
  const email = html.match(/"email"\s*:\s*"([^"]+@[^"]+)"/i)?.[1];
  const planType = html.match(/"planType"\s*:\s*"([^"]+)"/i)?.[1];

  if (email) chunks.add(email);
  if (planType) chunks.add(`planType ${planType}`);

  return [...chunks].join("\n");
}

async function readProfileMenuText(page: Page) {
  const candidates = [
    page.locator('button[aria-label*="profile" i]').first(),
    page.locator('button[aria-label*="account" i]').first(),
    page.locator('[data-testid*="profile" i]').first(),
    page.locator("header button").last(),
    page.locator("button").filter({ hasText: /plus|pro|free|team|enterprise/i }).last()
  ];

  for (const candidate of candidates) {
    if ((await candidate.count().catch(() => 0)) === 0) continue;
    await candidate.click({ timeout: 3000 }).catch(() => undefined);
    await page.waitForTimeout(400);
    const menuText = await page
      .locator('[role="menu"], [role="dialog"], [data-radix-popper-content-wrapper]')
      .last()
      .innerText({ timeout: 2000 })
      .catch(() => "");
    if (/@|plus|pro|free|team|enterprise/i.test(menuText)) return menuText;
  }

  return "";
}

function parseMaybeJson(text: string) {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isChatGptUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "chatgpt.com" || parsed.hostname.endsWith(".chatgpt.com");
  } catch {
    return false;
  }
}

async function launchBrowser(
  profilePath: string,
  browserMode: BrowserMode,
  viewport: { width: number; height: number }
) {
  const preferences = browserPreferences();
  const errors: string[] = [];
  const isHidden = browserMode === "hidden";

  for (const preference of preferences) {
    try {
      return await chromium.launchPersistentContext(profilePath, {
        ...browserChannel(preference),
        headless: false,
        viewport,
        locale: "en-US",
        extraHTTPHeaders: {
          "Accept-Language": "en-US,en;q=0.9"
        },
        args: [
          "--lang=en-US",
          "--window-size=" + viewport.width + "," + viewport.height,
          "--window-position=" + (isHidden ? "-32000,-32000" : "40,40"),
          "--new-window",
          "--disable-blink-features=AutomationControlled"
        ],
        ignoreDefaultArgs: ["--enable-automation"],
        timeout: 60_000
      });
    } catch (error) {
      errors.push(`${preference}: ${friendlyScrapeError(error)}`);
    }
  }

  throw new Error(errors.join(" | "));
}

function browserPreferences(): BrowserPreference[] {
  const configured = process.env.CODEX_TRACKER_BROWSER as BrowserPreference | undefined;
  if (configured) return [configured, "chrome", "msedge", "chromium"];
  return ["chrome", "msedge", "chromium"];
}

function browserChannel(preference: BrowserPreference) {
  return preference === "chromium" ? {} : { channel: preference };
}

function needsLoginSnapshot(): UsageSnapshot {
  return {
    tier: "unknown",
    windows: [],
    fetchedAt: new Date().toISOString(),
    status: "needs_login",
    source: "dom",
    error: "Login required."
  };
}

function browserBusySnapshot(): UsageSnapshot {
  return {
    tier: "unknown",
    windows: [],
    fetchedAt: new Date().toISOString(),
    status: "error",
    source: "dom",
    error: "Browser already open for this account. Finish login or close that Chromium window, then retry."
  };
}

function friendlyScrapeError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/Executable doesn't exist/i.test(message)) {
    return "Playwright Chromium is not installed. Run `npx playwright install chromium`.";
  }
  if (/spawn UNKNOWN/i.test(message)) {
    return "Headed Chromium could not open from this terminal. Run the app from a desktop terminal, or retry refresh after login.";
  }
  if (/Opening in existing browser session|profile is already in use/i.test(message)) {
    return "Browser already open for this account. Finish login or close that Chromium window, then retry.";
  }
  return message;
}
