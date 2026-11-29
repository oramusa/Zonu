"""Offline, reviewed-region adapter. No automatic UAD mapping or OCR inference."""
import hashlib
import json
import re
import sys
from pathlib import Path
import pdfplumber
from lxml import etree

VERSION = 'reviewed-region-adapter-v1'
FIELDS = {'grossLivingArea', 'effectiveDate', 'finalValue'}


def read_limited(path, limit):
    with Path(path).open('rb') as f:
        content = f.read(limit + 1)
    if len(content) > limit:
        raise ValueError('source_size_limit')
    return content


def digest(content):
    return hashlib.sha256(content).hexdigest()


def extract(pdf_path, xml_path, profile_path):
    import io
    profile = json.loads(read_limited(profile_path, 65536))
    pdf_bytes = read_limited(pdf_path, 20 * 1024 * 1024)
    xml_bytes = read_limited(xml_path, 16 * 1024 * 1024)
    if (profile.get('reviewedPair') is not True or not profile.get('version') or
        profile.get('pdfSha256') != digest(pdf_bytes) or
        profile.get('xmlSha256') != digest(xml_bytes)):
        raise ValueError('unreviewed_or_changed_pair')
    fields = profile.get('fields', {})
    if set(fields) != FIELDS:
        raise ValueError('unsupported_field_profile')
    parser = etree.XMLParser(no_network=True, resolve_entities=False, load_dtd=False)
    xml = etree.fromstring(xml_bytes, parser)
    if xml.getroottree().docinfo.doctype:
        raise ValueError('xml_declarations_forbidden')
    pair_id = digest((digest(pdf_bytes) + ':' + digest(xml_bytes)).encode())
    result = {'pdf': {}, 'xml': {}, 'adapterVersion': VERSION,
              'pairBasis': 'reviewer-declared-document-pair-not-independently-certified'}
    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        if len(pdf.pages) > 20:
            raise ValueError('page_limit')
        for field, spec in fields.items():
            page_no, bbox = spec['page'], spec['bbox']
            if type(page_no) is not int or not 1 <= page_no <= len(pdf.pages):
                raise ValueError('invalid_page')
            page = pdf.pages[page_no - 1]
            if (len(bbox) != 4 or any(type(n) not in (float, int) for n in bbox) or
                not 0 <= bbox[0] < bbox[2] <= page.width or
                not 0 <= bbox[1] < bbox[3] <= page.height):
                raise ValueError('invalid_bbox')
            raw = (page.crop(tuple(bbox)).extract_text() or '').strip()
            if len(raw) > 256:
                raise ValueError('field_excerpt_limit')
            # Never pick a convenient number from a region containing other text.
            if field == 'effectiveDate':
                usable = bool(re.fullmatch(r'\d{4}-\d{2}-\d{2}', raw))
            else:
                usable = bool(re.fullmatch(r'\(?-?\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\)?', raw))
            common = {'reportId': pair_id, 'basis': spec['basis'],
                      'methodVersion': VERSION + '/' + profile['version']}
            result['pdf'][field] = dict(common, unit=spec.get('pdfUnit', spec.get('unit')), value=raw if usable else None, rawValue=raw,
                documentId=digest(pdf_bytes), page=page_no, bbox=bbox,
                method='native-pdf-reviewed-region/pdfplumber-' + pdfplumber.__version__,
                evidenceStatus='source-located' if usable else 'review-required')
            xpath = spec['xmlPath']
            # Simple absolute element paths only; no descendant scans/functions.
            if not re.fullmatch(r'(?:/[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?(?:\[[1-9]\d*\])?)+', xpath):
                raise ValueError('unsupported_xpath')
            nodes = xml.xpath(xpath, namespaces=profile.get('namespaces', {}))
            value = None
            if len(nodes) == 1 and isinstance(nodes[0], etree._Element) and not len(nodes[0]):
                value = nodes[0].text
            if value is not None and len(value) > 256:
                raise ValueError('field_excerpt_limit')
            result['xml'][field] = dict(common, unit=spec.get('xmlUnit', spec.get('unit')), value=value, rawValue=value or '', xmlPath=xpath,
                documentId=digest(xml_bytes), method='local-xml/lxml-' + etree.LXML_VERSION.__str__(),
                evidenceStatus='source-located' if value is not None else 'review-required')
    return result


if __name__ == '__main__':
    try:
        print(json.dumps(extract(*sys.argv[1:])))
    except Exception:
        # No source fragments, credentials or filesystem paths in diagnostics.
        print(json.dumps({'error': 'Source extraction failed; inspect the reviewed profile locally.'}))
        sys.exit(2)
