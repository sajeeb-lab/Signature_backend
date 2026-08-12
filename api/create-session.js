import { connectDB, Signature } from "../lib/db.js";
import { applyCors, handlePreflight } from "../lib/cors.js";

// POST — called by the ServiceM8 add-on when a link is generated.
// Body: { linkKey, type, jobUUID, clientUUID, clientName, termsText?, docId? }
export default async function handler(req, res) {
  applyCors(res);
  if (handlePreflight(req, res)) return;
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    await connectDB();

    const { linkKey, type, jobUUID, clientUUID, clientName, termsText, docId } =
      req.body || {};

    if (!linkKey || !type || !jobUUID) {
      return res
        .status(400)
        .json({ error: "Missing required fields (linkKey, type, jobUUID)" });
    }
    if (type === "terms" && !termsText) {
      return res.status(400).json({ error: "termsText is required for a terms link" });
    }
    if (type === "doc" && !docId) {
      return res.status(400).json({ error: "docId is required for a doc link" });
    }

    const record = await Signature.create({
      linkKey,
      type,
      jobUUID,
      clientUUID,
      clientName,
      termsText,
      docId,
      signatureStatus: "pending",
    });

    return res.status(200).json({ success: true, id: record._id });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: "Link already exists" });
    }
    console.error("create-session error:", err);
    return res.status(500).json({ error: "Server error" });
  }
}
