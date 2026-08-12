import { connectDB, Signature } from "../lib/db.js";
import { applyCors, handlePreflight } from "../lib/cors.js";

// GET ?k=<linkKey> — returns the raw signature PNG.
//
// This exists so Google Docs can fetch the signature image by URL while we
// build the signed PDF, instead of uploading the image to Google Drive. The
// bytes are only present in the DB for the brief window during doc signing
// (set right before compositing, cleared straight after), so this returns 404
// at every other time.
export default async function handler(req, res) {
  applyCors(res);
  if (handlePreflight(req, res)) return;

  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const k = url.searchParams.get("k");
    if (!k) return res.status(400).json({ error: "Missing key" });

    await connectDB();
    const record = await Signature.findOne({ linkKey: k }).lean();
    if (!record || !record.signatureData) {
      return res.status(404).json({ error: "No signature image available" });
    }

    const base64 = String(record.signatureData).replace(/^data:image\/\w+;base64,/, "");
    const buffer = Buffer.from(base64, "base64");

    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).end(buffer);
  } catch (err) {
    console.error("signature-image error:", err);
    return res.status(500).json({ error: "Server error" });
  }
}
