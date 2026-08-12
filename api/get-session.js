import { connectDB, Signature } from "../lib/db.js";
import { applyCors, handlePreflight } from "../lib/cors.js";

// GET ?k=<linkKey> — called by the signing page on load.
// Returns ONLY what the page needs to render. jobUUID / docId / clientUUID
// are deliberately not exposed anymore — the page never needs them, since
// /api/sign looks everything up server-side from the key.
export default async function handler(req, res) {
  applyCors(res);
  if (handlePreflight(req, res)) return;
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    await connectDB();

    const url = new URL(req.url, `http://${req.headers.host}`);
    const k = url.searchParams.get("k");
    if (!k) return res.status(400).json({ error: "Missing link key" });

    const record = await Signature.findOne({ linkKey: k }).lean();
    if (!record) return res.status(404).json({ error: "Invalid or expired link" });

    return res.status(200).json({
      type: record.type,
      clientName: record.clientName || null,
      termsText: record.type === "terms" ? record.termsText || "" : null,
      signatureStatus: record.signatureStatus,
    });
  } catch (err) {
    console.error("get-session error:", err);
    return res.status(500).json({ error: "Server error" });
  }
}
