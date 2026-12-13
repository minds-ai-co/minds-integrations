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

const PRINTABLE_ASCII = /^[\x20-\x7e]+$/;

/**
 * A mapped key wins: the same source event always returns the same run. A key
 * that is not printable ASCII (HTTP header values are read as latin1, so the
 * signature would not match) or too long is replaced by its SHA-256. Without
 * a mapped key each execution gets a fresh key and starts its own run: Zapier
 * gives an action no stable event ID, and a key derived from the item alone
 * would silently return the first run forever (always, for "No item").
 */
const idempotencyKeyFor = ({ mapped, randomId = crypto.randomUUID }) => {
  const key = text(mapped);
  if (!key) return `zapier-${randomId()}`;
  if (PRINTABLE_ASCII.test(key) && key.length <= MAX_IDEMPOTENCY_KEY_LENGTH) return key;
  return `zapier-${crypto.createHash("sha256").update(key).digest("hex")}`;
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
