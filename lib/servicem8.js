import fetch from "node-fetch";
import FormData from "form-data";

const SM8_BASE = "https://api.servicem8.com/api_1.0";
const API_KEY = process.env.SERVICEM8_API_KEY;

function assertKey() {
  if (!API_KEY) throw new Error("SERVICEM8_API_KEY environment variable is not set");
}

// Create a note under a job.
export async function createJobNote(jobUUID, note) {
  assertKey();
  const resp = await fetch(`${SM8_BASE}/note.json`, {
    method: "POST",
    headers: {
      "X-Api-Key": API_KEY,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      related_object: "job",
      related_object_uuid: jobUUID,
      note,
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`ServiceM8 note failed (${resp.status}): ${text}`);
  }
}

// Upload a file attachment to a job (ServiceM8's required two-step flow:
// create the Attachment record, then POST the bytes to <uuid>.file).
export async function uploadJobAttachment(jobUUID, { buffer, filename, fileType, contentType }) {
  assertKey();

  // Step 1 — create the attachment record.
  const metaResp = await fetch(`${SM8_BASE}/Attachment.json`, {
    method: "POST",
    headers: {
      "X-Api-Key": API_KEY,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      related_object: "job",
      related_object_uuid: jobUUID,
      attachment_name: filename,
      file_type: fileType, // include leading dot, e.g. ".png" / ".pdf"
      active: true,
    }),
  });
  if (!metaResp.ok) {
    const text = await metaResp.text();
    throw new Error(`ServiceM8 attachment metadata failed (${metaResp.status}): ${text}`);
  }

  const attachmentUUID = metaResp.headers.get("x-record-uuid");
  if (!attachmentUUID) {
    throw new Error("ServiceM8 did not return x-record-uuid for the attachment");
  }

  // Step 2 — upload the bytes.
  const form = new FormData();
  form.append("file", buffer, { filename, contentType });

  const fileResp = await fetch(`${SM8_BASE}/Attachment/${attachmentUUID}.file`, {
    method: "POST",
    headers: { "X-Api-Key": API_KEY, ...form.getHeaders() },
    body: form,
  });
  if (!fileResp.ok) {
    const text = await fileResp.text();
    throw new Error(`ServiceM8 file upload failed (${fileResp.status}): ${text}`);
  }

  return attachmentUUID;
}

// "data:image/png;base64,AAAA..." -> Buffer
export function dataUrlToBuffer(dataUrl) {
  const base64 = String(dataUrl).replace(/^data:image\/\w+;base64,/, "");
  return Buffer.from(base64, "base64");
}
