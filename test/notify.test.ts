import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { buildPayload, notify } from "../src/notify.js";

const lines = ["• $500 · a/b — Fix it\n  https://github.com/a/b/issues/1", "• $50 · c/d — Other\n  https://github.com/c/d/issues/2"];
const items = [{ url: "https://github.com/a/b/issues/1" }, { url: "https://github.com/c/d/issues/2" }];

describe("buildPayload", () => {
  it("uses Slack's text field", () => {
    expect(buildPayload("https://hooks.slack.com/services/T/B/x", "2 new bounties", lines, items)).toEqual({ text: ["2 new bounties", ...lines].join("\n") });
  });
  it("uses Discord's content field and stays within 2000 characters", () => {
    const many = Array.from({ length: 80 }, (_, i) => `• $${i} · owner/repo${i} — Some fairly long bounty title here\n  https://github.com/owner/repo${i}/issues/${i}`);
    const p = buildPayload("https://discord.com/api/webhooks/1/x", "80 new bounties", many, []) as { content: string };
    expect(Object.keys(p)).toEqual(["content"]);
    expect(p.content.length).toBeLessThanOrEqual(2000);
    expect(p.content.startsWith("80 new bounties\n• $0 ")).toBe(true);
    const shownCount = (p.content.match(/^• /gm) ?? []).length;
    expect(p.content.endsWith(`…and ${80 - shownCount} more`)).toBe(true);
  });
  it("sends text plus the raw rows to any other webhook", () => {
    expect(buildPayload("https://example.com/hook", "t", lines, items)).toEqual({ text: ["t", ...lines].join("\n"), items });
  });
  it("rejects something that is not an http(s) URL", () => {
    expect(() => buildPayload("not a url", "t", lines, items)).toThrow();
    expect(() => buildPayload("file:///etc/passwd", "t", lines, items)).toThrow();
  });
});

describe("notify", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? server.close(() => done()) : done())));
  const listen = (status: number, got: { body?: string; type?: string }) => new Promise<string>((resolve) => {
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d)).on("end", () => { got.body = body; got.type = req.headers["content-type"]; res.statusCode = status; res.end("ok"); });
    }).listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/hook`));
  });
  it("POSTs the JSON payload", async () => {
    const got: { body?: string; type?: string } = {};
    await notify(await listen(200, got), "2 new bounties", lines, items);
    expect(got.type).toBe("application/json");
    expect(JSON.parse(got.body!)).toEqual({ text: ["2 new bounties", ...lines].join("\n"), items });
  });
  it("throws when the webhook does not accept the message, without leaking the URL", async () => {
    const url = await listen(500, {});
    const err = await notify(url, "t", lines, items).then(() => null, (e: Error) => e);
    expect(err?.message).toBe("webhook responded 500");
  });
});
