const DISCORD_LIMIT = 2000;

/** Join as many lines as fit under `limit`, ending with a count of what was left out. */
function clip(title: string, lines: string[], limit: number): string {
  let text = title;
  for (let i = 0; i < lines.length; i++) {
    const tail = `\n…and ${lines.length - i - 1} more`;
    if (text.length + 1 + lines[i].length + tail.length > limit) return `${text}\n…and ${lines.length - i} more`;
    text += "\n" + lines[i];
  }
  return text;
}

/** Shape the message for the webhook's host: Slack, Discord, or a generic JSON receiver. */
export function buildPayload(webhook: string, title: string, lines: string[], items: unknown[]): Record<string, unknown> {
  const { protocol, hostname } = new URL(webhook);
  if (protocol !== "https:" && protocol !== "http:") throw new Error("webhook must be an http(s) URL");
  const text = [title, ...lines].join("\n");
  if (hostname === "hooks.slack.com") return { text };
  if (hostname === "discord.com" || hostname === "discordapp.com") return { content: clip(title, lines, DISCORD_LIMIT) };
  return { text, items };
}

/** POST the message. Throws if the webhook does not accept it; the URL (a secret) is never put in the error. */
export async function notify(webhook: string, title: string, lines: string[], items: unknown[]): Promise<void> {
  const body = JSON.stringify(buildPayload(webhook, title, lines, items));
  const res = await fetch(webhook, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`webhook responded ${res.status}`);
}
