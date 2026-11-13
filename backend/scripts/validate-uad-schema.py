"""Offline check against the pinned official GSE UAD 3.6 combined schema."""
import hashlib
import io
import sys
import zipfile
from pathlib import Path

from lxml import etree

PREFIX = "GSE_UAD_3.6.0_v1.3/Combined/"
ENTRY = "GSE_UAD_3.6.0_v1.3.xsd"
DIGEST = "00a30dd88463653ac8eebf52ef23f96e71f1f16d8f8c09bf6c365a71c3e2eae8"


class LocalSchemas(etree.Resolver):
    def __init__(self, schemas):
        self.schemas = schemas

    def resolve(self, url, public_id, context):
        if url not in self.schemas:
            raise OSError("Schema reference outside approved bundle")
        return self.resolve_string(self.schemas[url], context, base_url=url)


def main():
    with Path(sys.argv[1]).open("rb") as bundle:
        data = bundle.read(1024 * 1024)
    if hashlib.sha256(data).hexdigest() != DIGEST:
        return 2
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        schemas = {name: archive.read(PREFIX + name) for name in
                   (ENTRY, "GSE_UAD_3.6.0_xlink_v1.3.xsd", "xml.xsd")}
    parser = etree.XMLParser(no_network=True, resolve_entities=False, load_dtd=False)
    parser.resolvers.add(LocalSchemas(schemas))
    schema = etree.XMLSchema(etree.fromstring(schemas[ENTRY], parser, base_url=ENTRY))
    with Path(sys.argv[2]).open("rb") as report:
        raw = report.read(16 * 1024 * 1024 + 1)
    if len(raw) > 16 * 1024 * 1024:
        return 2
    try:
        doc = etree.fromstring(raw, parser)
        return 3 if doc.getroottree().docinfo.doctype or not schema.validate(doc) else 0
    except etree.XMLSyntaxError:
        return 3


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, zipfile.BadZipFile, etree.LxmlError):
        sys.exit(2)
