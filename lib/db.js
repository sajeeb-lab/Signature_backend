import mongoose from "mongoose";

// Cache the connection across warm serverless invocations.
let cached = global.__mongoose;
if (!cached) cached = global.__mongoose = { conn: null, promise: null };

export async function connectDB() {
  if (cached.conn) return cached.conn;
  if (!cached.promise) {
    if (!process.env.MONGODB_URI) {
      throw new Error("MONGODB_URI environment variable is not set");
    }
    cached.promise = mongoose.connect(process.env.MONGODB_URI);
  }
  cached.conn = await cached.promise;
  return cached.conn;
}

// One schema for the whole system (previously duplicated 3 different ways).
const SignatureSchema = new mongoose.Schema(
  {
    linkKey: { type: String, required: true, unique: true },
    type: { type: String, enum: ["terms", "doc"], required: true },

    jobUUID: { type: String, required: true },
    clientUUID: { type: String },
    clientName: { type: String },

    termsText: { type: String }, // used by "terms" flow
    docId: { type: String }, // used by "doc" flow

    // Lifecycle: pending -> processing -> done
    // (reverts to "pending" if a write fails, so the client can retry)
    signatureStatus: {
      type: String,
      enum: ["pending", "processing", "done"],
      default: "pending",
    },

    // Transient: base64 signature bytes, held only while the doc PDF is being
    // built so our own /api/signature-image endpoint can serve the image to
    // Google Docs. Cleared as soon as the PDF is produced.
    signatureData: { type: String },

    // Resumable progress flags so a retry after a partial failure never
    // duplicates work (e.g. never creates a second note).
    noteCreated: { type: Boolean, default: false },
    attachmentUploaded: { type: Boolean, default: false },

    signedAt: { type: Date },
  },
  { timestamps: true } // adds createdAt + updatedAt automatically
);

SignatureSchema.index({ linkKey: 1 });
SignatureSchema.index({ jobUUID: 1 });

export const Signature =
  mongoose.models.Signature || mongoose.model("Signature", SignatureSchema);
