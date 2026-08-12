import { connectDB, Signature } from "../lib/db.js";
import { applyCors, handlePreflight } from "../lib/cors.js";
import { createJobNote, uploadJobAttachment, dataUrlToBuffer } from "../lib/servicem8.js";
import { renderSignedPdf } from "../lib/google.js";

// If a claim gets stuck in "processing" longer than this (e.g. a function
// timed out mid-write), allow it to be reclaimed so the link isn't bricked.
const STALE_MS = 2 * 60 * 1000;

// POST { key, signature } — the ONLY write the signing page makes.
//
// Everything the write needs (jobUUID, type, docId, terms text) is looked up
// from the record by `key`; the page can no longer point a signature at a
// different job. Success is decided here: the page shows "captured" only if
// this returns 200.
export default async function handler(req, res) {
  applyCors(res);
  if (handlePreflight(req, res)) return;
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { key, signature } = req.body || {};
  if (!key) return res.status(400).json({ error: "Missing key" });
  if (!signature || !String(signature).startsWith("data:image")) {
    return res.status(400).json({ error: "Missing or invalid signature image" });
  }

  try {
    await connectDB();

    // ---- Atomic claim: exactly one request can move pending -> processing ----
    const staleCutoff = new Date(Date.now() - STALE_MS);
    const record = await Signature.findOneAndUpdate(
      {
        linkKey: key,
        $or: [
          { signatureStatus: "pending" },
          { signatureStatus: "processing", updatedAt: { $lt: staleCutoff } },
        ],
      },
      { $set: { signatureStatus: "processing" } },
      { new: true }
    );

    if (!record) {
      // Couldn't claim it — explain why.
      const existing = await Signature.findOne({ linkKey: key }).lean();
      if (!existing) return res.status(404).json({ error: "Invalid or expired link" });
      if (existing.signatureStatus === "done") {
        return res.status(409).json({
          error: "already_signed",
          message: "This link has already been signed.",
        });
      }
      return res.status(409).json({
        error: "in_progress",
        message: "This signature is already being processed.",
      });
    }

    // ---- Do the work. Any throw reverts the claim so the client can retry. ----
    try {
      if (record.type === "terms") {
        // Note text comes from the DB, never from the client.
        if (!record.noteCreated) {
          await createJobNote(record.jobUUID, record.termsText || "");
          record.noteCreated = true;
          await record.save();
        }
        if (!record.attachmentUploaded) {
          const buffer = dataUrlToBuffer(signature);
          await uploadJobAttachment(record.jobUUID, {
            buffer,
            filename: `signature-${record.jobUUID}.png`,
            fileType: ".png",
            contentType: "image/png",
          });
          record.attachmentUploaded = true;
          await record.save();
        }
      } else if (record.type === "doc") {
        if (!record.attachmentUploaded) {
          // Stash the image bytes so /api/signature-image can serve them to Google.
          record.signatureData = signature;
          await record.save();

          const base =
            process.env.PUBLIC_BASE_URL ||
            `${req.headers["x-forwarded-proto"] || "https"}://${
              req.headers["x-forwarded-host"] || req.headers.host
            }`;
          const imageUrl = `${base}/api/signature-image?k=${encodeURIComponent(key)}`;

          const pdfBuffer = await renderSignedPdf({ docId: record.docId, imageUrl });

          await uploadJobAttachment(record.jobUUID, {
            buffer: pdfBuffer,
            filename: `signed-${record.jobUUID}.pdf`,
            fileType: ".pdf",
            contentType: "application/pdf",
          });

          record.attachmentUploaded = true;
          record.signatureData = undefined; // drop transient bytes
          await record.save();
        }
      } else {
        throw new Error(`Unknown record type: ${record.type}`);
      }

      // ---- Success ----
      record.signatureStatus = "done";
      record.signedAt = new Date();
      record.signatureData = undefined;
      await record.save();

      return res.status(200).json({ success: true });
    } catch (workErr) {
      console.error("sign work error:", workErr);
      // Revert to pending so the client can retry; progress flags persist so
      // completed steps (e.g. the note) are not repeated on the next attempt.
      try {
        record.signatureStatus = "pending";
        await record.save();
      } catch (_) {
        /* ignore */
      }
      return res.status(502).json({
        error: "processing_failed",
        message: "Signature could not be completed. Please try again.",
      });
    }
  } catch (err) {
    console.error("sign error:", err);
    return res.status(500).json({ error: "Server error" });
  }
}
