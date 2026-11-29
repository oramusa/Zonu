"""Generate synthetic native-text PDF/XML pairs for adapter tests; not UAD samples."""
import hashlib
import json
import sys
from pathlib import Path
from xml.etree.ElementTree import Element, SubElement, tostring
from reportlab.pdfgen.canvas import Canvas

folder = Path(sys.argv[1])
options = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
fields = ['grossLivingArea', 'effectiveDate', 'finalValue']
values = ['1850', '2026-10-01', '250000']
bases = ['subject-above-grade-finished-area', 'appraisal-effective-date', 'final-opinion-of-market-value']
units = ['ft2', None, 'USD']
xml_nodes = None
if options.get('uadFixture'):
    from lxml import etree
    sample = Path(__file__).resolve().parent.parent / 'test/fixtures/uad36/SF1_Appraisal_v1.4.xml'
    root = etree.fromstring(sample.read_bytes())
    subject = root.xpath('//*[@ValuationUseType="SubjectProperty"]')
    assert len(subject) == 1
    gla = subject[0].xpath('.//*[local-name()="UnitStandardAboveGradeFinishedAreaMeasure"]')
    assert len(gla) == 1, 'This benchmark profile only covers the single-unit SF1 fixture'
    dates = root.xpath('//*[local-name()="AppraisalReportEffectiveDate"]')
    amounts = root.xpath('//*[local-name()="OpinionOfValueAmount"]')
    assert len(dates) == len(amounts) == 1
    xml_nodes = dict(zip(fields, [gla[0], dates[0], amounts[0]]))
    values = [xml_nodes[f].text for f in fields]


def fixture_xpath(node):
    from lxml import etree
    parts = []
    while node is not None:
        name = 'm:' + etree.QName(node).localname
        parent = node.getparent()
        if parent is not None:
            peers = [child for child in parent if child.tag == node.tag]
            if len(peers) > 1:
                name += '[' + str(peers.index(node) + 1) + ']'
        parts.append(name)
        node = parent
    return '/' + '/'.join(reversed(parts))

c = Canvas(str(folder / 'sample.pdf'), pagesize=(612, 792))
c.setFont('Helvetica-Bold', 14)
c.drawString(40, 760, 'SYNTHETIC EVIDENCE BENCHMARK - NOT AN APPRAISAL')
c.setFont('Helvetica', 12)
if not xml_nodes:
    root = Element('EVIDENCE_SAMPLE')
profile = {'version': 'synthetic-native-region-v1', 'reviewedPair': True, 'fields': {}}
for i, (field, value, basis, unit) in enumerate(zip(fields, values, bases, units)):
    y = 720 - i * 60
    c.drawString(40, y, field)
    c.drawString(240, y, options.get('pdf', {}).get(field, value))
    if xml_nodes:
        xml_nodes[field].text = options.get('xml', {}).get(field, value)
    else:
        SubElement(root, field).text = options.get('xml', {}).get(field, value)
    profile['fields'][field] = {'page': 1, 'bbox': [230, 792-y-15, 480, 792-y+5],
        'basis': basis, 'unit': unit, 'xmlPath': fixture_xpath(xml_nodes[field]) if xml_nodes else '/EVIDENCE_SAMPLE/' + field}
c.showPage()
c.save()
if xml_nodes:
    from lxml import etree
    profile['namespaces'] = {'m': etree.QName(root).namespace}
    xml_bytes = etree.tostring(root)
else:
    xml_bytes = tostring(root)
(folder / 'sample.xml').write_bytes(xml_bytes)
for kind in ['pdf', 'xml']:
    profile[kind+'Sha256'] = hashlib.sha256((folder / ('sample.'+kind)).read_bytes()).hexdigest()
(folder / 'profile.json').write_text(json.dumps(profile))
