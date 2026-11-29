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
import { extractSourceEvidence } from './sourceEvidenceAdapter.js';
import { reconcileFields } from './fieldReconciliation.js';
import path from 'path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { extractZipBuffer } from './zipExtract.js';
import { parseUadXml, mapUadToInternalSchema, detectUadReportMetadata } from './uadMapping.js';

const run = promisify(execFile);
const schemaScript = fileURLToPath(new URL('../scripts/validate-uad-schema.py', import.meta.url));
const schemaVersion = 'GSE UAD 3.6.0 v1.3 (2024-08-05)';

async function checkSchema(xmlPath, bundle) {
  if (!bundle || !xmlPath) return 'not-validated';
  try {
    await run('python3', [schemaScript, path.resolve(bundle), path.resolve(xmlPath)], {
      timeout: 5000, maxBuffer: 8192,
    });
    return 'valid';
  } catch (error) {
    return error.code === 3 ? 'invalid' : 'not-validated';
  }
}

// Compare references against the extracted inventory only; never open a path
// supplied by XML. Official sample fixtures use two leading backslashes.
function imageReferenceFindings(parsed, xmlPath, imagePaths) {
  const names = new Set(imagePaths.map(p => path.relative(path.dirname(xmlPath), p).split(path.sep).join('/')));
  const pending = [parsed];
  let invalid = 0;
  let missing = 0;
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    if (Object.hasOwn(node, 'ImageFileLocationIdentifier')) {
      const value = node.ImageFileLocationIdentifier;
      const ref = typeof value === 'string' ? value.replace(/^\\\\/, '').replaceAll('\\', '/') : '';
      if (!ref.startsWith('Images/') || ref.split('/').some(part => !part || part === '.' || part === '..') ||
          /[:?#%\x00-\x1f]/.test(ref)) invalid++;
      else if (!names.has(ref)) missing++;
    }
    for (const value of Object.values(node)) if (value && typeof value === 'object') pending.push(value);
  }
  return { invalid, missing };
}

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
 * NOTE on memory: this takes a Buffer (matching the shape of a memory-storage
 * multer upload) rather than streaming directly from a file path on disk. For
 * a 60-100MB ZIP that's a real memory cost — routes/bulk.js's equivalent
 * avoids this by streaming from `req.file.path` (disk storage) straight into
 * unzipper. If/when this route sees real production volume, switching this
 * function to accept a file path instead of a Buffer (and having the route
 * pass `req.file.path` directly) would match that more memory-efficient
 * pattern. Left as a buffer for now since this is scaffolding, not yet
 * wired into any high-volume path.
 */
export async function ingestUadZip(buffer, extractDir, { schemaBundle = process.env.UAD_SCHEMA_BUNDLE, sourceEvidenceProfile = process.env.UAD_SOURCE_EVIDENCE_PROFILE } = {}) {
  const warnings = [];
  const reconciliationIssues = [];
  const packageFindings = [];

  // extractZipBuffer, not unzipper.Extract directly — see zipExtract.js for
  // the silent >16-file truncation bug found and fixed there. A real UAD
  // delivery ZIP's images folder commonly has 20-40+ photos, so this bug
  // was live here too, not just in routes/bulk.js.
  await extractZipBuffer(buffer, extractDir);

  const { xmlPaths, pdfPaths, imagePaths } = walkExtractedFiles(extractDir);

  const review = (code, message) => packageFindings.push({ code, message, category: 'delivery-package', severity: 'review' });
  if (buffer.length > 60 * 1024 * 1024) review('UCDP_SIZE_REVIEW', 'This ZIP exceeds the 60 MB UCDP delivery limit under the app’s binary-megabyte convention. Local analysis acceptance is not UCDP acceptance.');
  if (xmlPaths.length !== 1) review('XML_COUNT', 'A UAD 3.6 delivery must contain exactly one XML data file; confirm package contents.');
  if (pdfPaths.length !== 1) review('PDF_COUNT', 'Confirm the human-readable URAR PDF in this delivery package.');
  if (imagePaths.some(p => !path.relative(extractDir, p).split(path.sep).includes('Images'))) review('IMAGE_FOLDER', 'UCDP requires associated images in a case-sensitive Images folder.');
  if (!imagePaths.length) review('IMAGES_UNCONFIRMED', 'No associated image files were found; confirm delivery package completeness.');

  if (xmlPaths.length === 0) warnings.push('No XML file found in the ZIP — this may not be a valid UAD 3.6 delivery.');
  if (xmlPaths.length > 1) warnings.push(`Found ${xmlPaths.length} XML files — expected exactly 1. No XML selected`);
  if (pdfPaths.length === 0) warnings.push('No human-readable PDF found in the ZIP.');
  if (pdfPaths.length > 1) warnings.push(`Found ${pdfPaths.length} PDF files — expected exactly 1. No PDF selected`);

  // Ambiguous XML cannot be safely selected as the appraisal source.
  const xmlPath = xmlPaths.length === 1 ? xmlPaths[0] : null;
  const pdfPath = pdfPaths.length === 1 ? pdfPaths[0] : null;
  const xmlTooLarge = xmlPath && fs.statSync(xmlPath).size > 16 * 1024 * 1024;
  if (xmlTooLarge) {
    review('XML_SIZE_LIMIT', 'XML exceeds the local 16 MiB processing limit.');
    warnings.push('XML exceeds the local processing limit.');
  }
  const xmlContent = xmlPath && !xmlTooLarge ? fs.readFileSync(xmlPath, 'utf8') : null;

  // Field mapping — see uadMapping.js for the real logic (verified against
  // backend/test/fixtures/uad36/SF1_Appraisal_v1.4.xml and Appendix G-1) and
  // uadMapping.test.js for regression coverage.
  let normalized = null;
  let schemaStatus = 'not-validated';
  if (xmlContent) {
    try {
      const parsedXml = parseUadXml(xmlContent);
      if (detectUadReportMetadata(parsedXml).reportFormat !== '3.6') throw new Error('XML is not a supported UAD 3.6 subject valuation message.');
      const { invalid, missing } = imageReferenceFindings(parsedXml, xmlPath, imagePaths);
      if (invalid) review('IMAGE_REFERENCE_INVALID', `${invalid} image reference(s) are not supported package-relative Images paths.`);
      if (missing) review('IMAGE_REFERENCE_MISSING', `${missing} image reference(s) do not match files in the package.`);
      schemaStatus = await checkSchema(xmlPath, schemaBundle);
      // A confirmed schema failure must not proceed to scoring.
      if (schemaStatus === 'invalid') warnings.push('XML failed local GSE UAD 3.6 subschema validation.');
      else normalized = mapUadToInternalSchema(parsedXml);
    } catch (err) {
      warnings.push(`Could not map XML to internal schema: ${err.message}`);
    }
  }

  if (sourceEvidenceProfile && normalized) {
    try {
      if (!pdfPath || !xmlPath) throw new Error('Unique source pair unavailable');
      const evidence = await extractSourceEvidence({ pdfPath, xmlPath, profilePath: sourceEvidenceProfile });
      normalized.fieldReconciliation = reconcileFields(evidence, normalized, { bindSource: 'xml' });
    } catch {
      normalized.fieldReconciliation = reconcileFields();
      review('SOURCE_EVIDENCE_UNAVAILABLE', 'Configured source evidence extraction could not be completed; source review required.');
    }
    reconciliationIssues.push(...normalized.fieldReconciliation.fields.filter(f => f.status !== 'VERIFIED').map(f => `${f.field}: ${f.status} — ${f.reason}`));
  }
  packageFindings.push({
    code: { valid: 'SCHEMA_VALID', invalid: 'SCHEMA_INVALID', 'not-validated': 'SCHEMA_NOT_VALIDATED' }[schemaStatus],
    category: 'xml-schema', severity: schemaStatus === 'valid' ? 'info' : 'review',
    schemaVersion, status: schemaStatus,
    message: `${schemaVersion}: ${schemaStatus}. Local XSD status does not establish UCDP acceptance.`,
  });
  return { extractDir, xmlPath, xmlContent, pdfPath, imagePaths, normalized, warnings, packageFindings, reconciliationIssues };
}
