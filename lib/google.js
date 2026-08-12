import { google } from "googleapis";
import { Readable } from "node:stream";

// Accept the placeholder in any case: {{SIGNATURE}}, {{signature}}, etc.
const PLACEHOLDER = "{{signature}}";
const PLACEHOLDER_LEN = PLACEHOLDER.length; // 13
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Fixed signature size in the exported PDF (matches the original auth-test.js).
const SIGNATURE_SIZE = {
  width: { magnitude: 250, unit: "PT" },
  height: { magnitude: 80, unit: "PT" },
};

function getClients() {
  const email = process.env.GOOGLE_CLIENT_EMAIL;
  const key = process.env.GOOGLE_PRIVATE_KEY;
  if (!email || !key) {
    throw new Error("GOOGLE_CLIENT_EMAIL / GOOGLE_PRIVATE_KEY are not set");
  }
  const auth = new google.auth.JWT(email, null, key.replace(/\\n/g, "\n"), [
    "https://www.googleapis.com/auth/drive",
    "https://www.googleapis.com/auth/documents",
  ]);
  return {
    drive: google.drive({ version: "v3", auth }),
    docs: google.docs({ version: "v1", auth }),
  };
}

// Locate the placeholder in the document body, case-insensitively.
function findPlaceholder(document) {
  const content = document.data.body.content || [];
  for (const block of content) {
    if (!block.paragraph) continue;
    for (const el of block.paragraph.elements || []) {
      const text = el.textRun?.content;
      if (!text) continue;
      const pos = text.toLowerCase().indexOf(PLACEHOLDER);
      if (pos !== -1) {
        const index = el.startIndex + pos;
        return {
          index,
          deleteRange: { startIndex: index, endIndex: index + PLACEHOLDER_LEN },
        };
      }
    }
  }
  return null;
}

// Insert the signature image, trying the reliable Drive image URL formats in
// turn. Google occasionally changes which of these it will fetch, and there can
// be a short propagation delay after the file is made public, so each format is
// retried a couple of times before moving to the next.
async function insertSignatureImage(docs, documentId, fileId, index) {
  const urls = [
    `https://lh3.googleusercontent.com/d/${fileId}`,
    `https://drive.google.com/uc?export=view&id=${fileId}`,
    `https://drive.google.com/uc?id=${fileId}`,
  ];

  let lastErr;
  for (const uri of urls) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await docs.documents.batchUpdate({
          documentId,
          requestBody: {
            requests: [
              {
                insertInlineImage: {
                  uri,
                  location: { index },
                  objectSize: SIGNATURE_SIZE,
                },
              },
            ],
          },
        });
        return; // success
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || err);
        if (/not found|not accessible|image|download|unavailable|internal|50\d/i.test(msg)) {
          await sleep(1000 * (attempt + 1)); // wait for propagation, then retry
          continue;
        }
        break; // different error for this URL — try the next format
      }
    }
  }
  throw lastErr;
}

/**
 * Stamp the signature into the Google Doc identified by `docId` and export it
 * to PDF. The signature image is uploaded to the shared drive, made readable so
 * Google Docs can fetch it, inserted at {{SIGNATURE}} / {{signature}}, and then
 * deleted once the PDF is produced.
 *
 * The doc is edited in place. We INSERT the image first, then delete the
 * placeholder — so if the insert fails, the placeholder is untouched and a
 * retry finds it again cleanly.
 */
export async function renderSignedPdf({ docId, signatureBuffer }) {
  const { drive, docs } = getClients();
  let imageFileId = null;

  try {
    // 1. upload the signature image to the shared drive
    const created = await drive.files.create({
      requestBody: {
        name: `signature-${Date.now()}.png`,
        mimeType: "image/png",
        parents: process.env.SHARED_DRIVE_FOLDER_ID
          ? [process.env.SHARED_DRIVE_FOLDER_ID]
          : undefined,
      },
      media: { mimeType: "image/png", body: Readable.from(signatureBuffer) },
      fields: "id",
      supportsAllDrives: true,
    });
    imageFileId = created.data.id;

    // 2. make it readable by anyone with the link so Docs can fetch it
    await drive.permissions.create({
      fileId: imageFileId,
      requestBody: { role: "reader", type: "anyone" },
      supportsAllDrives: true,
    });

    // 3. find the placeholder ({{SIGNATURE}} / {{signature}})
    const document = await docs.documents.get({ documentId: docId });
    const found = findPlaceholder(document);
    const insertIndex = found
      ? found.index
      : document.data.body.content.at(-1).endIndex - 1;

    // 4. insert the image
    await insertSignatureImage(docs, docId, imageFileId, insertIndex);

    // 5. remove the placeholder text (shifted right by 1 after the image insert)
    if (found) {
      await docs.documents.batchUpdate({
        documentId: docId,
        requestBody: {
          requests: [
            {
              deleteContentRange: {
                range: {
                  startIndex: found.index + 1,
                  endIndex: found.deleteRange.endIndex + 1,
                },
              },
            },
          ],
        },
      });
    }

    // 6. export to PDF
    const pdf = await drive.files.export(
      { fileId: docId, mimeType: "application/pdf" },
      { responseType: "arraybuffer" }
    );
    return Buffer.from(pdf.data);
  } finally {
    // 7. always delete the temporary signature image from the drive
    if (imageFileId) {
      await drive.files
        .delete({ fileId: imageFileId, supportsAllDrives: true })
        .catch(() => {});
    }
  }
}
