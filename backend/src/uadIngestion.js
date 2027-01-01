/* ============================================================================
 * backend/src/uadIngestion.js
 *
 * UAD 3.6 delivery ZIP ingestion. A UAD 3.6 delivery is a ZIP (spec'd up to
 * 60MB) containing:
 *   - one XML data file (the structured appraisal data, MISMO v3.6-based)
 *   - one human-readable PDF (the rendered form, for display/records —
 *     NOT what we parse; the XML is the source of truth)
 *   - an images folder (separate JPEGs referenced by the PDF/XML)
 *
 * This module extracts the ZIP, locates those three pieces, and (via
 * uadMapping.js) maps the XML into the same internal schema aiAnalysis.js
 * produces for the PDF/AI path — verified against a real sample (Appendix
 * D-1) and the official field-mapping guide (Appendix G-1), see
 * backend/test/fixtures/uad36/ and uadMapping.test.js.
 *
 * The mapped `normalized` output flows through the exact same downstream
 * pipeline as the AI path, unchanged (computeScore -> buildBiasAnalysis ->
 * saveResult) — wired up in routes/uad.js, run synchronously (no BullMQ
 * queue — mapping is fast, in-process, deterministic work, unlike the PDF
 * path's AI call; see routes/uad.js's module comment for the full tradeoff).
 * ============================================================================ */
import fs from 'fs';
import unzipper from 'unzipper';
import path from 'path';
import { extractOpenedZip } from './zipExtract.js';
import { config } from './config.js';
import { parseUadXml, mapUadToInternalSchema, detectUadReportMetadata } from './uadMapping.js';

const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.avif', '.bmp', '.gif', '.heic', '.heif', '.tif', '.tiff', '.webp']);

// Recursively walks the extracted ZIP contents, sorting files into the three
// categories we care about. Mirrors routes/bulk.js's findPdfsRecursive —
// same reasoning: zip tools often nest everything inside a subfolder rather
// than putting files at the top level, and __MACOSX/dotfiles are Finder/zip
// metadata junk to skip, not real content.
function walkExtractedFiles(dir) {
  const xmlPaths = [];
  const pdfPaths = [];
  const imagePaths = [];

  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === '.xml') xmlPaths.push(fullPath);
      else if (ext === '.pdf') pdfPaths.push(fullPath);
      else if (IMAGE_EXTENSIONS.has(ext)) imagePaths.push(fullPath);
    }
  }
  walk(dir);
  return { xmlPaths, pdfPaths, imagePaths };
}

/**
 * ingestUadZip — extracts a UAD 3.6 delivery ZIP, locates its XML data
 * file, human-readable PDF, and image files, and maps the XML into the
 * internal schema (see uadMapping.js). `normalized` is null if no XML was
 * found or mapping threw (reported via `warnings` instead of throwing, so
 * a malformed/unexpected file doesn't crash the whole request).
 *
 * @param {Buffer} buffer - the raw ZIP file contents.
 * @param {string} extractDir - directory to extract into (caller creates
 *   and is responsible for cleaning up — this function only writes into it,
 *   matching routes/bulk.js's pattern of cleanup happening at the route
 *   level after the response is built, not inside the extraction helper).
 * @returns {Promise<{
 *   extractDir: string,
 *   xmlPath: string|null,
 *   xmlContent: string|null,
 *   pdfPath: string|null,
 *   imagePaths: string[],
 *   normalized: object|null,
 *   warnings: string[],
 * }>}
 *
 * The buffer adapter remains available for fixtures and callers that already
 * hold a ZIP in memory. HTTP uploads use the file adapter below.
 */
export async function ingestUadZip(buffer, extractDir) {
  return ingestOpenedUadZip(await unzipper.Open.buffer(buffer), buffer.length, extractDir);
}

/**
 * Process a staged archive without reading the compressed ZIP into memory.
 * The caller must own the private source and destination for the entire
 * operation. The XML alone is read into memory under its existing size cap.
 */
export async function ingestUadZipFile(zipPath, extractDir) {
  const stat = await fs.promises.lstat(zipPath);
  if (!stat.isFile()) throw new Error('Invalid UAD ZIP source');
  if (stat.size > config.maxUadZipSizeMb * 1024 ** 2) {
    throw Object.assign(new Error('UAD ZIP exceeds the local file size limit'), { status: 413 });
  }
  return ingestOpenedUadZip(await unzipper.Open.file(zipPath), stat.size, extractDir);
}

async function ingestOpenedUadZip(archive, archiveBytes, extractDir) {
  const warnings = [];
  const packageFindings = [];

  // Inspect original archive names, not filesystem-normalized casing.
  // Reuse this opened directory for bounded per-entry extraction.
  const misplacedImage = archive.files.some(entry => {
    if (entry.type !== 'File') return false;
    const parts = entry.path.replaceAll('\\', '/').split('/').filter(Boolean);
    if (parts.some(part => part.startsWith('.') || part === '__MACOSX')) return false;
    const filename = parts.pop() || '';
    return IMAGE_EXTENSIONS.has(path.extname(filename).toLowerCase()) && !parts.includes('Images');
  });
  await extractOpenedZip(archive, extractDir, {
    maxEntries: 2000,
    maxFileBytes: config.maxUadEntrySizeMb * 1024 ** 2,
    maxTotalBytes: config.maxUadExpandedSizeMb * 1024 ** 2,
  });

  const { xmlPaths, pdfPaths, imagePaths } = walkExtractedFiles(extractDir);

  const review = (code, message) => packageFindings.push({ code, message, category: 'delivery-package', severity: 'review' });
  if (archiveBytes > 60 * 1024 * 1024) review('UCDP_SIZE_REVIEW', 'This ZIP exceeds the 60 MB UCDP delivery limit under the app’s binary-megabyte convention. Local analysis acceptance is not UCDP acceptance.');
  if (xmlPaths.length !== 1) review('XML_COUNT', 'A UAD 3.6 delivery must contain exactly one XML data file; confirm package contents.');
  if (pdfPaths.length !== 1) review('PDF_COUNT', 'Confirm the human-readable URAR PDF in this delivery package.');
  if (misplacedImage) review('IMAGE_FOLDER', 'UCDP requires associated images in a case-sensitive Images folder.');
  if (!imagePaths.length) review('IMAGES_UNCONFIRMED', 'No associated image files were found; confirm delivery package completeness.');
  review('SCHEMA_NOT_VALIDATED', 'Official UAD 3.6 subschema is absent from this repository. Mapping success does not establish UCDP schema compliance.');

  if (xmlPaths.length === 0) warnings.push('No XML file found in the ZIP — this may not be a valid UAD 3.6 delivery.');
  if (xmlPaths.length > 1) warnings.push(`Found ${xmlPaths.length} XML files — expected exactly 1. No XML source was selected.`);
  if (pdfPaths.length === 0) warnings.push('No human-readable PDF found in the ZIP.');
  if (pdfPaths.length > 1) warnings.push(`Found ${pdfPaths.length} PDF files — expected exactly 1. Verify the human-readable report.`);

  // Ambiguous XML cannot be safely selected as the appraisal source.
  const xmlPath = xmlPaths.length === 1 ? xmlPaths[0] : null;
  const pdfPath = pdfPaths[0] || null;
  if (xmlPath && fs.statSync(xmlPath).size > config.maxUadXmlSizeMb * 1024 ** 2) {
    throw Object.assign(new Error('UAD XML exceeds the local parsing size limit'), {status: 413});
  }
  const xmlContent = xmlPath ? fs.readFileSync(xmlPath, 'utf8') : null;

  // Field mapping — see uadMapping.js for the real logic (verified against
  // backend/test/fixtures/uad36/SF1_Appraisal_v1.4.xml and Appendix G-1) and
  // uadMapping.test.js for regression coverage.
  let normalized = null;
  if (xmlContent) {
    try {
      const parsedXml = parseUadXml(xmlContent);
      if (detectUadReportMetadata(parsedXml).reportFormat !== '3.6') throw new Error('XML is not a supported UAD 3.6 subject valuation message.');
      normalized = mapUadToInternalSchema(parsedXml);
    } catch (err) {
      // Only stable user-facing categories are returned. Validator/parser
      // exception strings may contain raw XML content or local paths.
      if (err?.message === 'XML is not a supported UAD 3.6 subject valuation message.') warnings.push(err.message);
      else if (err?.message === 'XML document type/entity declarations are not supported.') warnings.push(err.message);
      else warnings.push('Could not map the XML. Verify that it is a well-formed UAD 3.6 subject valuation report.');
    }
  }

  return { extractDir, xmlPath, xmlContent, pdfPath, imagePaths, normalized, warnings, packageFindings };
}
