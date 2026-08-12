import { google } from "googleapis";

const PLACEHOLDER = "{{SIGNATURE}}";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// Locate {{SIGNATURE}} in the document body.
function findPlaceholder(document) {
  const content = document.data.body.content || [];
  for (const block of content) {
    if (!block.paragraph) continue;
    for (const el of block.paragraph.elements || []) {
      const text = el.textRun?.content;
      if (!text) continue;
      const pos = text.indexOf(PLACEHOLDER);
      if (pos !== -1) {
        const index = el.startIndex + pos;
        return {
          index,
          deleteRange: { startIndex: index, endIndex: index + PLACEHOLDER.length },
        };
      }
    }
  }
  return null;
}

// The image insert is the only step that depends on Google fetching an
// external URL, so it's the only one we retry (the URL may not be reachable
// on the very first attempt).
async function insertImageWithRetry(docs, documentId, requests, attempts = 4) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      await docs.documents.batchUpdate({ documentId, requestBody: { requests } });
      return;
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err);
      const transient = /image|fetch|access|download|unavailable|internal|50\d/i.test(msg);
      if (!transient || i === attempts - 1) throw err;
      await sleep(800 * (i + 1));
    }
  }
  throw lastErr;
}

/**
 * Stamp the signature into the Google Doc identified by `docId`, then export
 * it to PDF. Edits the doc IN PLACE (matches the original behaviour) — no copy,
 * no Drive writes. The image is fetched by Google from `imageUrl`, which is
 * served by our own backend.
 *
 * Ordering matters: we INSERT the image first, then delete the placeholder.
 * The insert is the step that can fail (Google fetching the image URL); doing
 * it first means a failed attempt leaves the placeholder untouched, so a retry
 * finds it again cleanly instead of appending the signature to the end.
 *
 * Assumes each doc is signed once (confirmed: we are not reusing one doc across
 * multiple jobs). If that ever changes, switch to a copy-first approach.
 */
export async function renderSignedPdf({ docId, imageUrl }) {
  const { drive, docs } = getClients();

  const document = await docs.documents.get({ documentId: docId });
  const found = findPlaceholder(document);

  if (found) {
    // 1. insert the image at the placeholder position (retried)
    await insertImageWithRetry(docs, docId, [
      {
        insertInlineImage: {
          uri: imageUrl,
          location: { index: found.index },
          objectSize: {
            width: { magnitude: 250, unit: "PT" },
            height: { magnitude: 80, unit: "PT" },
          },
        },
      },
    ]);

    // 2. delete the placeholder text, now shifted right by 1 (the image
    //    occupies a single index at found.index)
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
  } else {
    // No placeholder found — append the signature at the end of the doc.
    const insertIndex = document.data.body.content.at(-1).endIndex - 1;
    await insertImageWithRetry(docs, docId, [
      {
        insertInlineImage: {
          uri: imageUrl,
          location: { index: insertIndex },
          objectSize: {
            width: { magnitude: 250, unit: "PT" },
            height: { magnitude: 80, unit: "PT" },
          },
        },
      },
    ]);
  }

  // 3. export the doc to PDF
  const pdf = await drive.files.export(
    { fileId: docId, mimeType: "application/pdf" },
    { responseType: "arraybuffer" }
  );
  return Buffer.from(pdf.data);
}
