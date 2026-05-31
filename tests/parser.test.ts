import { describe, expect, it } from "vitest";
import { looksLikeLoginPage, parseUsageJson, parseUsageText } from "../src/lib/parser";

describe("usage parser", () => {
  it("parses free single-window usage", () => {
    const snapshot = parseUsageText(
      "Codex usage Free tier 8 of 10 remaining resets in 4 hours"
    );

    expect(snapshot.status).toBe("ok");
    expect(snapshot.tier).toBe("free");
    expect(snapshot.windows).toHaveLength(1);
    expect(snapshot.windows[0]).toMatchObject({
      kind: "single",
      remaining: 8,
      limit: 10,
      resetAt: "4 hours"
    });
  });

  it("parses paid 5-hour and weekly windows", () => {
    const snapshot = parseUsageText(
      [
        "Codex usage ChatGPT Plus",
        "5 hours 12 / 30 remaining resets in 2 hours",
        "1 week 75 / 150 remaining resets on Jun 2"
      ].join("\n")
    );

    expect(snapshot.status).toBe("ok");
    expect(snapshot.tier).toBe("paid");
    expect(snapshot.windows).toHaveLength(2);
    expect(snapshot.windows[0]).toMatchObject({
      kind: "five_hour",
      remaining: 12,
      limit: 30
    });
    expect(snapshot.windows[1]).toMatchObject({
      kind: "weekly",
      remaining: 75,
      limit: 150
    });
  });

  it("handles used-of wording", () => {
    const snapshot = parseUsageText(
      "Codex usage Pro 5 hours 9 used of 50 resets in 1 hour 1 week 20 used of 200"
    );

    expect(snapshot.windows[0]).toMatchObject({
      kind: "five_hour",
      used: 9,
      limit: 50,
      remaining: 41
    });
    expect(snapshot.windows[1]).toMatchObject({
      kind: "weekly",
      used: 20,
      limit: 200,
      remaining: 180
    });
  });

  it("parses Codex analytics percentage cards and profile metadata", () => {
    const snapshot = parseUsageText(
      [
        "Codex Analytics",
        "Balance",
        "Codex usage draws from your shared agentic usage limit",
        "5 hour usage limit",
        "84% remaining",
        "Resets 3:19 PM",
        "Weekly usage limit",
        "98% remaining",
        "Resets Jun 7, 2026 10:19 AM",
        "Credits remaining",
        "0",
        "ME",
        "PLUS",
        "paid.user@example.com"
      ].join("\n")
    );

    expect(snapshot.status).toBe("ok");
    expect(snapshot.tier).toBe("paid");
    expect(snapshot.planName).toBe("Plus");
    expect(snapshot.email).toBe("paid.user@example.com");
    expect(snapshot.windows).toHaveLength(3);
    expect(snapshot.windows[0]).toMatchObject({
      kind: "five_hour",
      percentRemaining: 84,
      resetAt: "3:19 PM"
    });
    expect(snapshot.windows[1]).toMatchObject({
      kind: "weekly",
      percentRemaining: 98,
      resetAt: "Jun 7, 2026 10:19 AM"
    });
    expect(snapshot.windows[2]).toMatchObject({
      kind: "credits",
      remaining: 0
    });
  });

  it("parses localized Codex analytics labels", () => {
    const snapshot = parseUsageText(
      [
        "Codex Analytics",
        "Balance",
        "Ibinabawas ang paggamit ng Codex sa iyong pinagsasaluhang limit sa paggamit ng agentic",
        "5 oras na limit sa paggamit",
        "84% natitira",
        "Magre-reset sa 3:19 PM",
        "Lingguhang limit sa paggamit",
        "97% natitira",
        "Magre-reset sa Hun 7, 2026 11:19 AM",
        "Mga credit na natitira",
        "0",
        "PRO",
        "paid.user@example.com"
      ].join("\n")
    );

    expect(snapshot.status).toBe("ok");
    expect(snapshot.tier).toBe("paid");
    expect(snapshot.planName).toBe("Pro");
    expect(snapshot.windows).toHaveLength(3);
    expect(snapshot.windows[0]).toMatchObject({
      kind: "five_hour",
      percentRemaining: 84,
      resetAt: "3:19 PM"
    });
    expect(snapshot.windows[1]).toMatchObject({
      kind: "weekly",
      percentRemaining: 97,
      resetAt: "Hun 7, 2026 11:19 AM"
    });
    expect(snapshot.windows[2]).toMatchObject({
      kind: "credits",
      remaining: 0
    });
  });

  it("does not extend localized reset text into page sections", () => {
    const snapshot = parseUsageText(
      [
        "Codex Analytics",
        "Balance",
        "Lingguhang limit sa paggamit",
        "97% natitira",
        "Magre-reset sa Hun 7, 2026 11:19 AM",
        "Detalye ng paggamit",
        "Personal na paggamit",
        "Walang data para sa panahong ito"
      ].join(" ")
    );

    expect(snapshot.status).toBe("ok");
    expect(snapshot.windows[0]).toMatchObject({
      kind: "weekly",
      percentRemaining: 97,
      resetAt: "Hun 7, 2026 11:19 AM"
    });
  });

  it("prefers Pro over lower-plan text", () => {
    const snapshot = parseUsageText(
      "Codex Analytics Free trial text Upgrade to Plus PRO pro.user@example.com 5 hour usage limit 60% remaining Weekly usage limit 90% remaining"
    );

    expect(snapshot.tier).toBe("paid");
    expect(snapshot.planName).toBe("Pro");
  });

  it("detects login page text", () => {
    expect(
      looksLikeLoginPage("Log in Sign up Continue with Google Get responses tailored to you")
    ).toBe(true);
    expect(parseUsageText("Log in Sign up Continue with Microsoft").status).toBe(
      "needs_login"
    );
  });

  it("rejects anti-bot challenge pages", () => {
    const snapshot = parseUsageText(
      "Enable JavaScript and cookies to continue cloudflare challenge-platform"
    );

    expect(snapshot.status).toBe("error");
    expect(snapshot.error).toContain("Cloudflare");
  });

  it("rejects Cloudflare verification handoff pages", () => {
    const snapshot = parseUsageText(
      "Verification successful. Waiting for chatgpt.com to respond"
    );

    expect(snapshot.status).toBe("error");
    expect(snapshot.error).toContain("Cloudflare");
  });

  it("rejects analytics shell before usage values render", () => {
    const snapshot = parseUsageText(
      "Codex Analytics Balance Usage Code review Account menu"
    );

    expect(snapshot.status).toBe("error");
    expect(snapshot.windows).toHaveLength(0);
    expect(snapshot.error).toContain("no usage values");
  });

  it("parses json payload text", () => {
    const snapshot = parseUsageJson({
      plan: "Plus",
      feature: "Codex usage",
      fiveHour: "5 hours 3 / 12 remaining resets in 44 minutes",
      week: "1 week 20 / 100 remaining resets on Friday"
    });

    expect(snapshot.status).toBe("ok");
    expect(snapshot.windows[0].remaining).toBe(3);
    expect(snapshot.windows[1].remaining).toBe(20);
  });
});
