const crypto = require("crypto");

// The external trigger of a Minds automation. It is authenticated by the
// automation's own signing secret (shown once when the automation is activated
// or its secret is rotated), not by the API key.
const TRIGGER_BASE_URL = "https://getminds.ai/api/webhooks/automations";
const ITEM_KINDS = ["url", "text", "file"];
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `v1=<hex HMAC-SHA256(secret, "<timestamp>.<idempotency key>.<raw body>")>`,
 * exactly as server/domain/automations/external-trigger.ts verifies it.
 */
const signTriggerRequest = (secret, timestamp, idempotencyKey, rawBody) =>
  `v1=${crypto.createHmac("sha256", secret).update(`${timestamp}.${idempotencyKey}.${rawBody}`).digest("hex")}`;

const text = (value) => (value === undefined || value === null ? "" : String(value).trim());

/** The run's item from the action's fields, or null when none is sent. */
const buildItem = (input, fail) => {
  const kind = text(input.itemKind) || "none";
  if (kind === "none") return null;
  if (!ITEM_KINDS.includes(kind)) throw fail(`Item type must be one of none, ${ITEM_KINDS.join(", ")}.`);
  const label = text(input.itemLabel);
  const item = { kind };
  if (kind === "text") {
    const value = text(input.itemText);
    if (!value) throw fail("Enter the item text.");
    item.text = value;
  } else {
    const url = text(input.itemUrl);
    if (!url) throw fail("Enter the item URL.");
    if (!(kind === "file" ? /^https:\/\//i : /^https?:\/\//i).test(url)) {
      throw fail(kind === "file" ? "A file URL must start with https://." : "A URL must start with http:// or https://.");
    }
    item.url = url;
    if (kind === "file") {
      const name = text(input.itemName);
      const mimeType = text(input.itemMimeType);
      if (name) item.name = name;
      if (mimeType) item.mimeType = mimeType;
    }
  }
  if (label) item.label = label;
  return item;
};

/**
 * A mapped key wins. Otherwise the key is derived from the Zap, the
 * automation and the exact body, so a replayed or retried step converges on
 * the same run.
 */
const idempotencyKeyFor = ({ mapped, zapId, automationId, rawBody }) => {
  const key = text(mapped);
  if (key) return key;
  const digest = crypto.createHash("sha256").update(`${zapId || ""}\n${automationId}\n${rawBody}`).digest("hex");
  return `zapier-${digest}`;
};

const errorCode = (body) => {
  if (!body || typeof body !== "object") return null;
  const data = body.data && typeof body.data === "object" ? body.data : null;
  return (data && data.code) || body.code || null;
};

const errorText = (body) => {
  if (!body || typeof body !== "object") return null;
  return body.message || body.statusMessage || null;
};

module.exports = {
  ITEM_KINDS,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  TRIGGER_BASE_URL,
  UUID,
  buildItem,
  errorCode,
  errorText,
  idempotencyKeyFor,
  signTriggerRequest,
};
